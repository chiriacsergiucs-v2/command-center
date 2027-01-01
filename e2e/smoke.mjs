// Drives the critical user workflows through the real UI of a built application, against a fake Anthropic API.
// Run: pnpm e2e  (needs a globally installed Playwright with Chromium; records no traces or videos).
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeAnthropic, MODELS } from '../tests/ai/fake-anthropic.ts';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(), '/'));
const { chromium } = require('playwright');

const KEY = 'sk-ant-e2e-0123456789';
const PORT = 4300 + Math.floor(Math.random() * 500);

if (!process.env.E2E_SKIP_BUILD) execFileSync('pnpm', ['build'], { cwd: root, stdio: 'inherit' });

// A model without effort support.
MODELS.push('claude-haiku-4-5');
const fake = await fakeAnthropic();
fake.state.responder = () => ({ chunks: ['The fake model ', 'says hello.'] });

async function startServer() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-e2e-'));
  const child = spawn('node', ['dist/server/index.js'], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(PORT),
      ANTHROPIC_BASE_URL: fake.url,
      APP_MASTER_KEY: '',
      APP_MASTER_KEY_FILE: '',
      SECURE_COOKIES: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  for (let i = 0; ; i++) {
    if (child.exitCode !== null || i > 100) throw new Error(`server did not start:\n${log}`);
    if (log.includes('listening') && (await fetch(`http://localhost:${PORT}/healthz`).catch(() => null))?.ok) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  return {
    log: () => log,
    stop: async () => {
      if (child.exitCode === null) {
        child.kill('SIGTERM');
        await new Promise((r) => child.once('exit', r));
      }
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

async function workflow(browser, width) {
  const base = `http://localhost:${PORT}`;
  const context = await browser.newContext({ viewport: { width, height: 800 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const problems = [];
  page.on('pageerror', (e) => problems.push(`page error at ${page.url()}: ${e.message}`));
  page.on('console', (m) => {
    if (/content security policy|refused to (load|execute|apply|connect)/i.test(m.text())) problems.push(`CSP at ${page.url()}: ${m.text()}`);
  });
  page.on('response', (r) => {
    if (r.status() >= 500) problems.push(`HTTP ${r.status()} ${r.url()}`);
  });
  const step = (name) => console.log(`  [${width}] ${name}`);
  const see = (text) => page.getByText(text).filter({ visible: true }).first().waitFor();
  const button = (name, exact = true) => page.getByRole('button', { name, exact });
  const nav = async (name) => {
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();
  };
  /** Nothing may push the page wider than the viewport (E32). */
  const fits = async (where) => {
    const wide = await page.evaluate(() => document.documentElement.scrollWidth);
    if (wide > width + 1) problems.push(`${where} is ${wide}px wide in a ${width}px viewport`);
  };

  try {
    step('setup');
    await page.goto(base);
    await page.getByLabel('Email').fill('owner@example.com');
    await page.getByLabel('Password').fill('correct-horse-battery');
    await button('Create account').click();
    await page.getByRole('navigation', { name: 'Main' }).waitFor();
    await fits('dashboard');

    step('create a token');
    await nav('Settings');
    await page.getByLabel('Token label').fill('laptop');
    await page.getByLabel('Source ID').fill('claude-code');
    await button('Create token').click();
    const token = (await page.getByRole('region', { name: 'New token' }).locator('pre').first().textContent()).trim();
    await fits('settings');

    step('create a collection');
    await nav('Collections');
    await page.getByLabel('Name', { exact: true }).fill('Spare parts');
    await button('Create').click();
    await page.waitForURL('**/collections/spare-parts/settings');
    await fits('collection settings');

    step('create a rule');
    await nav('Rules');
    await page.getByRole('link', { name: 'New rule' }).click();
    await page.getByLabel('Name', { exact: true }).fill('Collect parts');
    await page.getByLabel('Value', { exact: true }).fill('gearbox');
    await page.getByRole('combobox', { name: 'Add action' }).selectOption('add_item');
    await button('Add action').click();
    await page.getByRole('combobox', { name: /^Collection/ }).selectOption('spare-parts');
    await fits('rule editor');
    await button('Save rule').click();
    await page.waitForURL(/\/rules\/(?!new)[^/]+$/);

    step('ingest a session through the API');
    const response = await fetch(`${base}/api/v1/ingest/sessions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        schema: 'session-export/v1',
        source: { id: 'claude-code' },
        session: { external_id: 'e2e-1', revision: 1, status: 'active', title: 'Gearbox repair notes', started_at: new Date().toISOString() },
        messages: [
          { index: 0, role: 'user', content: 'Which gearbox seal do I need?' },
          { index: 1, role: 'assistant', content: 'The 40mm one.' },
        ],
        mode: 'full',
      }),
    });
    if (response.status !== 201) throw new Error(`ingestion returned ${response.status}: ${await response.text()}`);

    step('see the session');
    await nav('Sessions');
    await page.getByRole('link', { name: 'Gearbox repair notes' }).click();
    await see('Which gearbox seal do I need?');
    await fits('session detail');

    step('publish fields');
    const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const { version } = await (await fetch(`${base}/api/v1/publish/fields`, { headers: auth })).json();
    const published = await fetch(`${base}/api/v1/publish/sessions`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        schema: 'session-export/v1',
        source: { id: 'claude-code' },
        session: { external_id: 'e2e-2', revision: 1, status: 'archived', title: 'Published session', started_at: new Date().toISOString() },
        messages: [{ index: 0, role: 'user', content: 'Done.' }],
        mode: 'full',
        fields_version: version,
        fields: { summary: 'Seal size settled.', decisions: ['Use the 40mm seal'], open_tasks: [] },
      }),
    });
    if (published.status !== 201) throw new Error(`publish returned ${published.status}: ${await published.text()}`);
    await nav('Sessions');
    await page.getByRole('link', { name: 'Published session' }).click();
    await see('Use the 40mm seal');
    await fits('published session');
    await nav('Settings');
    await button('Add field').scrollIntoViewIfNeeded();
    await button('Save fields').click();
    await see('Saved.');
    await fits('publish fields');

    step('see the item');
    // The worker runs in the background: reload until the rule has added the item.
    for (let i = 0; ; i++) {
      await page.goto(`${base}/collections/spare-parts`);
      try {
        await button('Gearbox repair notes').waitFor({ timeout: 1000 });
        break;
      } catch (e) {
        if (i >= 10) throw e;
      }
    }
    await fits('collection');

    step('compose a prompt with a protected span');
    await nav('Prompts');
    await page.getByLabel('New prompt title').fill('Greeting');
    await button('Create').click();
    const editor = page.getByLabel('Prompt text');
    await editor.fill('NEVER SHARE SECRETS. Say hello to the team.');
    await button('Save new version').click();
    await see('Select text to lock');
    await editor.focus();
    await page.keyboard.press('Control+Home');
    for (let i = 0; i < 'NEVER SHARE SECRETS.'.length; i++) await page.keyboard.press('Shift+ArrowRight');
    await button('Keep unchanged').click();
    await button('Apply').click();
    const locked = page.getByRole('region', { name: 'Protected text' });
    await locked.getByText('NEVER SHARE SECRETS.').waitFor();
    await fits('prompt editor');

    step('save the API key');
    await nav('Settings');
    await page.getByLabel('API key', { exact: true }).fill(KEY);
    await button('Save key').click();
    await see('Key saved:');
    if ((await page.content()).includes(KEY)) problems.push('the saved key is visible in the page');
    await button('Test connection').click();
    await see('Connection works');

    step('execute the prompt');
    await nav('Execution');
    await page.getByRole('combobox', { name: /^Prompt/ }).selectOption({ label: 'Greeting' });
    await button('Run').click();
    await page.waitForURL(/\/execution\/[^/]+$/);
    await see('The fake model says hello.');
    await fits('execution detail');
    // Background AI work on ingested sessions may call the model too, so look for the execution's call, not the last one.
    const sent = fake.calls().map((c) => c.body.messages.at(-1).content);
    if (!sent.some((content) => content.includes('NEVER SHARE SECRETS.'))) problems.push(`protected text was not sent unchanged: ${sent.join(' | ')}`);

    step('see the history');
    await nav('Execution');
    await page.getByRole('row').filter({ hasText: 'Greeting' }).filter({ hasText: 'succeeded' }).waitFor();
    await fits('execution history');

    const tab = (name) => page.getByRole('group', { name: 'View' }).getByRole('button', { name, exact: true }).click();
    /** A click that the page may refuse. */
    const attempt = (locator) => locator.click({ timeout: 2000 }).catch(() => {});
    const newPrompt = async (title) => {
      await nav('Prompts');
      await page.getByLabel('New prompt title').fill(title);
      await button('Create').click();
      await editor.fill('Keep this line.');
      await button('Save new version').click();
      await see('Select text to lock');
    };

    step('an unsaved composition survives a lock on the Text tab');
    await newPrompt('Composed draft');
    await tab('Composer');
    await button('Start composing from its text').click();
    await button('Save new version').click();
    await button('Save new version').waitFor({ state: 'hidden' });
    const component = page.getByLabel('Component text');
    await component.fill('Unsaved composition.');
    await tab('Text');
    await editor.focus();
    await page.keyboard.press('Control+a');
    await attempt(button('Keep unchanged'));
    await attempt(button('Apply'));
    await page.waitForTimeout(500);
    await tab('Composer');
    if ((await component.inputValue()) !== 'Unsaved composition.') problems.push('locking text dropped the unsaved composition');
    await tab('Versions');
    await button('Roll back').first().waitFor();
    if (await button('Roll back').first().isEnabled()) problems.push('rollback is offered while the composition is unsaved');
    await fits('unsaved composition');

    step('an unsaved text survives a save on the Composer tab');
    await newPrompt('Text draft');
    await editor.fill('Unsaved text.');
    await tab('Composer');
    await attempt(button('Start composing from its text'));
    await attempt(button('Save new version'));
    await page.waitForTimeout(500);
    await tab('Text');
    if ((await editor.inputValue()) !== 'Unsaved text.') problems.push('a composer save dropped the unsaved text');
    await fits('unsaved text');

    step('run a model without effort support');
    await nav('Execution');
    await page.getByRole('combobox', { name: /^Model/ }).selectOption('claude-haiku-4-5');
    await page.locator('select[name="effort"]:disabled').waitFor();
    await page.getByLabel('Input').fill('No effort, please.');
    await button('Run').click();
    await page.waitForURL(/\/execution\/[^/]+$/);
    await see('The fake model says hello.');

    step('one pipeline editor after saving and switching');
    await nav('Postprocessing');
    const pipelineName = page.getByLabel('Name', { exact: true });
    const oneEditor = async (when, histories) => {
      // The lists reload after a save: let them land before counting.
      await page.waitForLoadState('networkidle');
      const editors = await button('Save pipeline').count();
      const runs = await page.getByRole('heading', { name: 'Run history' }).count();
      if (editors !== 1 || runs !== histories) problems.push(`${when}: ${editors} pipeline editors and ${runs} run histories`);
    };
    const addPipeline = async (title) => {
      await pipelineName.fill(title);
      await page.getByRole('combobox', { name: 'Add step' }).selectOption('summarise');
      await button('Add step').click();
      await button('Save pipeline').click();
      await see('Saved');
      await oneEditor(`after saving ${title}`, 1);
    };
    await pipelineName.waitFor();
    await addPipeline('First pipeline');
    await button('New pipeline').click();
    await oneEditor('after "New pipeline"', 0);
    await addPipeline('Second pipeline');
    await page.getByRole('combobox', { name: 'Pipeline', exact: true }).selectOption({ label: 'First pipeline' });
    await oneEditor('after choosing the first pipeline', 1);
    if ((await pipelineName.inputValue()) !== 'First pipeline') problems.push('the editor does not show the chosen pipeline');
    await fits('postprocessing');

    step('a long collection name does not widen any page');
    // The longest name the form takes, with nowhere to break.
    const long = 'Unbreakable'.repeat(10).slice(0, 100);
    await nav('Collections');
    // The pipeline editor also has a "Name" field: wait until this page has replaced it.
    await page.getByRole('heading', { name: 'Create a collection' }).waitFor();
    await page.getByLabel('Name', { exact: true }).fill(long);
    await page.getByLabel(/slug/).fill('long-name');
    await button('Create').click();
    await page.waitForURL('**/collections/long-name/settings');
    await page.getByRole('heading', { level: 1 }).waitFor();
    await fits('settings of a long-named collection');
    await nav('Collections');
    await page.getByRole('link', { name: long, exact: true }).waitFor();
    await fits('collection list with a long name');
    await page.getByRole('link', { name: long, exact: true }).click();
    await button('New item').waitFor();
    await fits('collection with a long name');
    await nav('Rules');
    await page.getByRole('link', { name: 'New rule' }).click();
    await page.getByRole('combobox', { name: 'Add action' }).selectOption('add_item');
    await button('Add action').click();
    await page.getByRole('combobox', { name: /^Collection/ }).selectOption('long-name');
    await fits('rule editor with a long collection name');
  } catch (e) {
    problems.push(`at ${page.url()}: ${e.message}`);
    console.log(
      (
        await page
          .locator('body')
          .innerText()
          .catch(() => '')
      ).slice(0, 3000),
    );
  } finally {
    await context.close();
  }
  return problems;
}

const browser = await chromium.launch();
const failures = [];
try {
  for (const width of [1280, 360]) {
    const server = await startServer();
    try {
      const problems = await workflow(browser, width);
      if (problems.length) console.log(server.log().slice(-3000));
      failures.push(...problems.map((p) => `[${width}] ${p}`));
    } finally {
      await server.stop();
    }
  }
} finally {
  await browser.close();
  await fake.close();
}
if (failures.length) {
  console.error(`E2E failed:\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log('E2E passed at 1280px and 360px');
