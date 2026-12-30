#!/usr/bin/env node
// Publish a Claude Code session with the required fields, write collection items, and run the hook.
// Needs push-session.mjs next to it. No dependencies, Node 22+.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { api, buildSession, convert, Fail, failure, findTranscript, push } from './push-session.mjs';

const USAGE = `Usage: command-center.mjs <command>
  fields                         print the required fields and their version
  publish [--session <id>] [--file <json>] [--active] [--no-tools] [--force]
                                 send the session with {"fields_version": "...", "fields": {...}}
                                 read from --file or standard input
  items list                     print collections and their field definitions
  items add <collection>         {"title": "...", "data": {...}, "status"?, "session"?} from --file or stdin
  items update <collection> <id> {"data"?: {...}, "status"?, "session"?} from --file or stdin
  status --session <id>          say whether this session was published
  dismiss --session <id>         drop a pending publish request of this session
  hook                           Claude Code hook (UserPromptSubmit, Stop, SessionEnd)
Environment: COMMAND_CENTER_TOKEN, COMMAND_CENTER_URL (default http://localhost:3000),
COMMAND_CENTER_SOURCE (default claude-code-local), COMMAND_CENTER_STATE (default ~/.command-center).`;

const stateDir = () => process.env.COMMAND_CENTER_STATE || path.join(os.homedir(), '.command-center');
const validId = (id) => typeof id === 'string' && /^[A-Za-z0-9-]{1,200}$/.test(id);
const stateFile = (id) => path.join(stateDir(), `${id}.json`);

function readState(id) {
  try {
    return JSON.parse(fs.readFileSync(stateFile(id), 'utf8'));
  } catch {
    return {};
  }
}

/** Only timestamps and flags are kept, never session text. */
function writeState(id, patch) {
  if (!validId(id)) return;
  fs.mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
  fs.writeFileSync(stateFile(id), JSON.stringify({ ...readState(id), ...patch }), { mode: 0o600 });
}

function parseArgs(argv) {
  const options = { tools: true, words: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--session') options.session = argv[++i];
    else if (a === '--file') options.input = argv[++i];
    else if (a === '--active') options.active = true;
    else if (a === '--no-tools') options.tools = false;
    else if (a === '--force') options.force = true;
    else if (a.startsWith('-')) throw new Fail(`Unknown option ${a}\n${USAGE}`);
    else options.words.push(a);
  }
  return options;
}

function readJson(file) {
  if (!file && process.stdin.isTTY) throw new Fail('Pass the JSON with --file or on standard input.');
  const text = fs.readFileSync(file ?? 0, 'utf8');
  try {
    const value = JSON.parse(text);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // reported below
  }
  throw new Fail('The input is not a JSON object.');
}

async function call(method, pathname, body) {
  const result = await api(method, pathname, body);
  if (result.status >= 300) throw failure(result);
  return result.body;
}

async function publish(options) {
  const input = readJson(options.input);
  // Deliberately not fetched here: sending the version shows that the list was read.
  if (typeof input.fields_version !== 'string' || !input.fields) {
    throw new Fail('The input needs "fields_version" and "fields". Run "fields" first and read its output.');
  }
  const file = findTranscript({ session: options.session });
  const { messages, info } = convert(file, options);
  if (!messages.length) throw new Fail(`No messages found in ${file}`);
  const session = buildSession(file, messages, info, { archived: !options.active });
  const send = (payload) => api('POST', '/api/v1/publish/sessions', { ...payload, fields_version: input.fields_version, fields: input.fields });
  const body = await push(send, process.env.COMMAND_CENTER_SOURCE || 'claude-code-local', session, messages, options.force);
  // Both ids: a resumed transcript can start with an earlier session's id.
  for (const id of new Set([session.external_id, options.session])) writeState(id, { published: Date.now(), requested: null });
  console.log(`published: session ${body.session_id} (external id ${session.external_id}), revision ${body.revision}`);
}

async function items(options) {
  const [action, collection, id] = options.words;
  const base = `/api/v1/collections`;
  if (action === 'list') return console.log(JSON.stringify(await call('GET', base), null, 2));
  if (action === 'add' && collection) {
    return console.log(JSON.stringify(await call('POST', `${base}/${encodeURIComponent(collection)}/items`, readJson(options.input))));
  }
  if (action === 'update' && collection && id) {
    const url = `${base}/${encodeURIComponent(collection)}/items/${encodeURIComponent(id)}`;
    return console.log(JSON.stringify(await call('PATCH', url, readJson(options.input))));
  }
  throw new Fail(USAGE);
}

// The whole prompt has to be the request. A mention, a question, a negation or a message injected by
// the harness (task notifications and the like) does not count.
const ENDING =
  /^\s*(?:\/publish-session(?:\s.*)?|(?:please\s+)?(?:archive|end|wrap[ -]up)\s+(?:this|the)\s+(?:session|chat|conversation)(?:\s+now)?(?:,?\s+please)?\s*[.!]?)\s*$/i;

const instructions = (id) =>
  `Before this session is archived or ended, publish it to command-center: (1) run \`node ~/.claude/command-center/command-center.mjs fields\` ` +
  `and read every field; (2) fill them from this session without inventing anything; (3) show the filled fields to the user; ` +
  `(4) send {"fields_version":"<version>","fields":{...}} on standard input to ` +
  `\`node ~/.claude/command-center/command-center.mjs publish --session ${id}\`. ` +
  `If the user did not mean to end this session, run \`node ~/.claude/command-center/command-center.mjs dismiss --session ${id}\`.`;

/** A state directory that cannot be written must not stop the hook. */
function remember(id, patch) {
  try {
    writeState(id, patch);
  } catch (error) {
    console.error(`command-center: cannot save session state: ${error.message}`);
  }
}

/** Never fails the session: a broken hook input or state file is ignored. */
function hook() {
  let input;
  try {
    input = JSON.parse(fs.readFileSync(0, 'utf8'));
  } catch {
    return;
  }
  const id = input.session_id;
  if (!validId(id)) return;
  const state = readState(id);

  if (input.hook_event_name === 'UserPromptSubmit' && ENDING.test(input.prompt ?? '')) {
    remember(id, { requested: Date.now(), reminded: false });
    console.log(instructions(id)); // plain stdout is added to Claude's context
  } else if (input.hook_event_name === 'Stop' && state.requested && !state.reminded && !input.stop_hook_active) {
    // Once per request, so a question to the user or a server that is down cannot loop.
    remember(id, { reminded: true });
    console.log(JSON.stringify({ decision: 'block', reason: `This session is not published yet. ${instructions(id)}` }));
  } else if (input.hook_event_name === 'SessionEnd' && (!state.published || state.requested)) {
    console.error(`command-center: session ${id} ended without publishing its latest state. Resume it and run /publish-session.`);
    process.exitCode = 2; // shows stderr to the user; SessionEnd cannot be blocked
  }
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (command === 'hook') return hook();
  const options = parseArgs(rest);
  if (command === 'fields') return console.log(JSON.stringify(await call('GET', '/api/v1/publish/fields'), null, 2));
  if (command === 'publish') return publish(options);
  if (command === 'items') return items(options);
  if ((command === 'status' || command === 'dismiss') && validId(options.session)) {
    if (command === 'dismiss') writeState(options.session, { requested: null });
    const { published, requested } = readState(options.session);
    return console.log(`published: ${published ? new Date(published).toISOString() : 'no'}; publish pending: ${requested ? 'yes' : 'no'}`);
  }
  if (command === '--help' || command === '-h') return console.log(USAGE);
  throw new Fail(USAGE);
}

main().catch((error) => {
  console.error(error instanceof Fail ? error.message : `Failed: ${error.cause?.message ?? error.message}`);
  process.exitCode = 1;
});
