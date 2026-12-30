#!/usr/bin/env node
// Push a local Claude Code transcript to command-center as session-export/v1. No dependencies, Node 22+.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const USAGE = `Usage: push-session.mjs [transcript.jsonl] [options]
  --session <id>   push the transcript with this session id
  --no-tools       leave out tool calls and tool results
  --archived       mark the session archived
  --force          overwrite a stored revision that differs
  --dry-run        print a summary, send nothing
Without a file or --session, the newest transcript of the current directory is used.
Environment: COMMAND_CENTER_TOKEN (required), COMMAND_CENTER_URL (default http://localhost:3000),
COMMAND_CENTER_SOURCE (default claude-code-local; must match the token's source),
CLAUDE_CONFIG_DIR (default ~/.claude).`;

const MAX_MESSAGES = 2000;
const MAX_CONTENT_BYTES = 200 * 1024;
const MAX_BATCH_BYTES = 8 * 1024 * 1024; // server limit is 10 MB per request
const TOOL_INPUT_CHARS = 2000;
const TOOL_RESULT_CHARS = 4000;
// Revision = transcript lines * STEP, leaving room for one revision per batch and for --force.
const STEP = 1000;

class Fail extends Error {}

function parseArgs(argv) {
  const options = { tools: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--session') options.session = argv[++i];
    else if (a === '--no-tools') options.tools = false;
    else if (a === '--archived') options.archived = true;
    else if (a === '--force') options.force = true;
    else if (a === '--dry-run') options.dryRun = true;
    else if (a === '--help' || a === '-h') options.help = true;
    else if (a.startsWith('-')) throw new Fail(`Unknown option ${a}\n${USAGE}`);
    else options.file = a;
  }
  return options;
}

function findTranscript({ file, session }) {
  if (file) return file;
  const root = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
  // An unsubstituted placeholder or empty value means "current directory".
  if (session && /^[A-Za-z0-9-]+$/.test(session)) {
    for (const dir of fs.readdirSync(root)) {
      const candidate = path.join(root, dir, `${session}.jsonl`);
      if (fs.existsSync(candidate)) return candidate;
    }
    throw new Fail(`No transcript for session ${session} under ${root}`);
  }
  const dir = path.join(root, process.cwd().replace(/[^A-Za-z0-9]/g, '-'));
  const newest = (fs.existsSync(dir) ? fs.readdirSync(dir) : [])
    .filter((f) => f.endsWith('.jsonl'))
    .map((f) => path.join(dir, f))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
  if (!newest) throw new Fail(`No transcript found in ${dir}. Pass a file path.`);
  return newest;
}

const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}\n[truncated ${text.length - max} characters]` : text);
const clipBytes = (text) => {
  const bytes = Buffer.from(text);
  if (bytes.length <= MAX_CONTENT_BYTES) return text;
  // Leave room for the marker; drop a character cut in half.
  return `${bytes
    .subarray(0, MAX_CONTENT_BYTES - 64)
    .toString()
    .replace(/\uFFFD+$/, '')}\n[truncated to 200 KB]`;
};
const iso = (value) => (value && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : null);
const blocksOf = (content) => (typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : []);
const textOf = (content) =>
  blocksOf(content)
    .map((b) => (b.type === 'text' ? b.text : `[${b.type}]`))
    .join('\n');

function convert(file, { tools }) {
  const rows = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      // A live session can have a half-written last line.
    }
  }

  const messages = [];
  const info = { lines: rows.length, title: null, aiTitle: null, cwd: null, version: null, model: null, sessionId: null, first: null, last: null };
  let openAssistant = null; // one API reply is written as several lines sharing message.id

  const add = (role, content, row, model = null) => {
    if (!content.trim()) return null;
    const message = { index: messages.length, role, content: clipBytes(content), created_at: iso(row.timestamp), model };
    messages.push(message);
    openAssistant = null;
    return message;
  };

  for (const row of rows) {
    if (row.type === 'ai-title') info.aiTitle = row.aiTitle;
    if (row.type === 'custom-title') info.title = row.customTitle;
    if (row.isSidechain) continue; // subagent traffic
    info.sessionId ??= row.sessionId ?? null;
    info.cwd ??= row.cwd ?? null;
    info.version = row.version ?? info.version;
    const at = iso(row.timestamp);
    if (at) {
      if (!info.first || at < info.first) info.first = at;
      if (!info.last || at > info.last) info.last = at;
    }

    // A prompt typed while Claude was busy is stored as an attachment.
    if (row.type === 'attachment' && row.attachment?.type === 'queued_command' && row.attachment.humanTurn && !row.attachment.isMeta) {
      add('user', textOf(row.attachment.prompt), row);
      continue;
    }
    if ((row.type !== 'user' && row.type !== 'assistant') || row.isMeta || row.isCompactSummary || !row.message) continue;

    const { content, id } = row.message;
    if (row.type === 'user') {
      const text = [];
      for (const block of blocksOf(content)) {
        if (block.type === 'tool_result') {
          if (tools) add('tool', `[tool result${block.is_error ? ' (error)' : ''}]\n${clip(textOf(block.content), TOOL_RESULT_CHARS)}`, row);
        } else text.push(block.type === 'text' ? block.text : `[${block.type}]`);
      }
      add('user', text.join('\n'), row);
      continue;
    }

    const model = row.message.model && !row.message.model.startsWith('<') ? row.message.model.slice(0, 200) : null;
    info.model = model ?? info.model;
    for (const block of blocksOf(content)) {
      // Thinking blocks are never sent.
      if (block.type === 'text') {
        if (openAssistant && openAssistant.id === id) {
          openAssistant.message.content = clipBytes(`${openAssistant.message.content}\n${block.text}`);
        } else {
          const message = add('assistant', block.text, row, model);
          if (message) openAssistant = { id, message };
        }
      } else if (block.type === 'tool_use' && tools) {
        add('tool', `[tool call: ${block.name}]\n${clip(JSON.stringify(block.input ?? {}), TOOL_INPUT_CHARS)}`, row, model);
      }
    }
  }
  return { messages, info };
}

function buildSession(file, messages, info, { archived }) {
  const firstPrompt = messages
    .find((m) => m.role === 'user')
    ?.content.split('\n')
    .find((l) => l.trim());
  const title = info.title || info.aiTitle || firstPrompt?.trim().slice(0, 120) || null;
  return {
    external_id: (info.sessionId || path.basename(file, '.jsonl')).slice(0, 200),
    revision: info.lines * STEP,
    status: archived ? 'archived' : 'active',
    title: title?.slice(0, 500) ?? null,
    started_at: info.first ?? fs.statSync(file).birthtime.toISOString(),
    ended_at: archived ? info.last : null,
    project: info.cwd ? path.basename(info.cwd).slice(0, 200) || null : null,
    repo: null,
    workspace: null,
    tags: ['claude-code'],
    metadata: { model: info.model, client_version: info.version?.slice(0, 200) ?? null },
  };
}

function batches(messages) {
  const out = [[]];
  let size = 0;
  for (const message of messages) {
    const bytes = Buffer.byteLength(JSON.stringify(message)) + 1;
    const batch = out.at(-1);
    if (batch.length && (batch.length === MAX_MESSAGES || size + bytes > MAX_BATCH_BYTES)) {
      out.push([message]);
      size = bytes;
    } else {
      batch.push(message);
      size += bytes;
    }
  }
  return out;
}

/** Sends one authenticated request to the app; the token never goes anywhere else. */
function api(method, pathname, body, headers = {}) {
  const token = process.env.COMMAND_CENTER_TOKEN;
  if (!token) throw new Fail('Set COMMAND_CENTER_TOKEN (create one in Settings, API tokens).');
  const url = new URL(`${(process.env.COMMAND_CENTER_URL || 'http://localhost:3000').replace(/\/+$/, '')}${pathname}`);
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && process.env.CC_ALLOW_HTTP !== '1') {
    throw new Fail('Refusing to send the token over plain HTTP to a remote host. Use https, or set CC_ALLOW_HTTP=1.');
  }
  return fetch(url, {
    method,
    redirect: 'error', // never forward the token elsewhere
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then(async (response) => ({
    status: response.status,
    body: await response.json().catch(() => {
      // A success page that is not JSON comes from a wrong address or a captive portal: nothing was stored.
      if (response.ok) throw new Fail('The server answered without JSON. Check COMMAND_CENTER_URL.');
      return {};
    }),
  }));
}

const ok = (r) => r.status === 200 || r.status === 201;
const failure = (r) =>
  new Fail(
    r.status === 409 && r.body.details?.fields_version
      ? 'The field list changed or no version was sent. Run `command-center.mjs fields` again, read it and resend.'
      : `Server answered ${r.status}: ${r.body.error ?? 'unknown error'}${r.body.details ? ` ${JSON.stringify(r.body.details).slice(0, 500)}` : ''}`,
  );

async function push(send, source, session, messages, force) {
  const chunks = batches(messages);
  const base = { schema: 'session-export/v1', source: { id: source } };
  const request = (chunk, revision, mode, baseRevision) =>
    send({ ...base, session: { ...session, revision }, messages: chunk, mode, ...(mode === 'patch' ? { base_revision: baseRevision } : {}) });

  if (chunks.length === 1) {
    let result = await request(messages, session.revision, 'full');
    if (result.status === 409 && force && result.body.current_revision !== undefined) {
      result = await request(messages, result.body.current_revision + 1, 'full');
    }
    if (!ok(result)) {
      if (result.status === 409 && result.body.current_revision !== undefined)
        throw new Fail(`${result.body.error} (stored revision ${result.body.current_revision}). Use --force to overwrite.`);
      throw failure(result);
    }
    return result.body;
  }

  // Too large for one request: a chain of patches, one revision per batch.
  // First send the last batch at the final revision: it is a no-op if already stored,
  // and otherwise is refused with the stored revision (or completes an upload missing only this batch).
  const final = session.revision + chunks.length - 1;
  const probe = await request(chunks.at(-1), final, 'patch', final - 1);
  if (ok(probe)) return { ...probe.body, outcome: probe.body.outcome };
  if (probe.status !== 409 || probe.body.current_revision === undefined) throw failure(probe);

  let current = probe.body.current_revision;
  let start = current >= session.revision && current < final ? current - session.revision + 1 : 0;
  let first = session.revision;
  if (current >= final) {
    if (!force) throw new Fail(`${probe.body.error} (stored revision ${current}). Use --force to overwrite.`);
    first = current + 1;
    start = 0;
  }
  let result;
  for (let i = start; i < chunks.length; i++) {
    // Patches cannot shorten a session, so only a new session starts with a full snapshot.
    result = current === 0 ? await request(chunks[i], first + i, 'full') : await request(chunks[i], first + i, 'patch', current);
    if (!ok(result)) throw failure(result);
    current = first + i;
  }
  return result.body;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) return console.log(USAGE);
  const file = findTranscript(options);
  const { messages, info } = convert(file, options);
  if (!messages.length) throw new Fail(`No messages found in ${file}`);
  const session = buildSession(file, messages, info, options);
  if (options.dryRun) {
    const roles = {};
    for (const m of messages) roles[m.role] = (roles[m.role] ?? 0) + 1;
    console.log(JSON.stringify({ file, external_id: session.external_id, revision: session.revision, batches: batches(messages).length, roles }, null, 2));
    return;
  }
  const body = await push(
    (payload) => api('POST', '/api/v1/ingest/sessions', payload),
    process.env.COMMAND_CENTER_SOURCE || 'claude-code-local',
    session,
    messages,
    options.force,
  );
  console.log(`${body.outcome}: session ${body.session_id}, revision ${body.revision}, ${body.message_count} messages`);
}

export { api, buildSession, convert, Fail, failure, findTranscript, push };

// Also imported by command-center.mjs, so main() runs only when this file is the one started.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Fail ? error.message : `Push failed: ${error.cause?.message ?? error.message}`);
    process.exitCode = 1;
  });
}
