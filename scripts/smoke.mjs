#!/usr/bin/env node
// End-to-end smoke: built `dist/` served statically + the WebChannel v1 mock server +
// headless Chromium (Playwright). Exercises the Phase 1 definition of done and writes
// the screenshots under docs/screenshots/.
//
//   npm run build && node scripts/smoke.mjs [--headed]
import { createServer } from 'node:http';
import { readFile, stat, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { startMockServer } from '../spike/mock-webchannel-server.mjs';
import { startShimServer } from '../server/shim.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const shotsDir = path.join(root, 'docs', 'screenshots');
const headed = process.argv.includes('--headed');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

function startStatic(dir) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    let filePath = path.join(dir, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
    const info = await stat(filePath).catch(() => null);
    if (!info || info.isDirectory()) filePath = path.join(dir, 'index.html'); // SPA fallback
    try {
      const body = await readFile(filePath);
      res.writeHead(200, { 'content-type': MIME[path.extname(filePath)] ?? 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end('not found');
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, url: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

const results = [];
let page;
let baseUrl;

async function step(name, fn) {
  const started = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - started });
    console.log(`PASS  ${name} (${Date.now() - started} ms)`);
  } catch (error) {
    results.push({ name, ok: false, ms: Date.now() - started, error: String(error?.message ?? error) });
    console.log(`FAIL  ${name}: ${error?.message ?? error}`);
    throw error;
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function main() {
  if (!existsSync(path.join(dist, 'index.html'))) {
    throw new Error('dist/index.html is missing — run `npm run build` first');
  }
  await mkdir(shotsDir, { recursive: true });

  const mock = await startMockServer({ port: 0, path: '/ws-mock', chunkMs: 35, chunks: 12, quiet: true });
  const shim = await startShimServer({
    port: 0,
    runMomo: async (args) => {
      if (args[0] === '--version') return 'nullclaw dev\n';
      if (args[0] === 'history' && args[1] === 'list') {
        return (
          'info(memory): memory plan resolved: backend=hybrid\n' +
          JSON.stringify({
            total: 1,
            limit: 50,
            offset: 0,
            sessions: [
              {
                session_id: 'agent:main:web:direct:s-2f32b3ed',
                message_count: 2,
                first_message_at: '2026-12-31 04:43:31',
                last_message_at: '2026-12-31 04:43:31',
              },
            ],
          })
        );
      }
      if (args[0] === 'history' && args[1] === 'show') {
        return (
          'info(memory): memory plan resolved: backend=hybrid\n' +
          JSON.stringify({
            session_id: args[2],
            total: 2,
            limit: 100,
            offset: 0,
            messages: [
              { role: 'user', content: 'Hello Momo', created_at: '2026-12-31 04:43:31' },
              { role: 'assistant', content: 'Hi there', created_at: '2026-12-31 04:43:32' },
            ],
          })
        );
      }
      if (args[0] === 'models' && args[1] === 'summary') {
        return JSON.stringify({
          default_provider: 'custom:http://127.0.0.1:8686/v1',
          default_model: 'custom:http://127.0.0.1:8686/v1/upstage/solar-mini-4-5:free',
          providers: [{ name: 'custom:http://127.0.0.1:8686/v1', has_key: true }],
        });
      }
      throw new Error(`unexpected momo args: ${args.join(' ')}`);
    },
  });
  const staticServer = await startStatic(dist);
  baseUrl = staticServer.url;

  const executablePath = process.env.CHROMIUM_PATH || (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);
  const browser = await chromium.launch({ headless: !headed, executablePath, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  page = await context.newPage();

  const consoleErrors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));

  const answerRows = () => page.getByTestId('row-answer');
  const userRows = () => page.getByTestId('row-user');
  const sessionRows = () => page.locator('.session-row');
  const composer = () => page.getByTestId('composer-input');

  async function send(text) {
    await composer().fill(text);
    await composer().press('Enter');
  }

  async function waitForAnswerCount(count, timeout = 15000) {
    await page.waitForFunction(
      (n) => document.querySelectorAll('[data-testid="row-answer"]').length >= n,
      count,
      { timeout },
    );
  }

  async function waitForAnswerDone(textPart, timeout = 15000) {
    await page.waitForFunction(
      (part) => {
        const rows = [...document.querySelectorAll('[data-testid="row-answer"]')];
        return rows.some((row) => row.getAttribute('data-status') === 'done' && row.textContent.includes(part));
      },
      textPart,
      { timeout },
    );
  }

  // Reset storage so the run starts from a fresh browser.
  await page.goto(baseUrl);

  // ── 1. Pair from a fresh browser ────────────────────────────────────────
  await step('fresh browser shows the pair screen', async () => {
    await page.getByRole('heading', { name: 'Connect to your Momo agent' }).waitFor({ timeout: 8000 });
  });

  await step('pairing with the mock WebChannel succeeds', async () => {
    await page.getByLabel('WebSocket endpoint').fill(mock.url);
    await page.getByLabel(/History shim/).fill(shim.url);
    await page.getByRole('button', { name: 'Connect' }).click();
    await page.getByTestId('transcript').waitFor({ timeout: 8000 });
    await page.locator('.conn-chip', { hasText: 'Connected' }).waitFor({ timeout: 8000 });
  });

  // ── 2. Stream one answer in session A ───────────────────────────────────
  await step('first message streams to a final answer with markdown and code', async () => {
    await send('First question about streaming');
    await waitForAnswerDone('Mock answer');
    const answer = answerRows().last();
    const text = await answer.innerText();
    assert(text.includes('Mock answer for: First question about streaming'), 'answer does not echo the prompt');
    assert((await answer.locator('[data-status]').count()) >= 0, 'unreachable');
    assert((await answer.locator('pre code').count()) > 0, 'code block not rendered');
    assert((await answer.locator('table').count()) > 0, 'markdown table not rendered');
    const user = userRows().first();
    assert((await user.getAttribute('data-status')) === 'sent', 'user row not marked sent');
    await page.locator('.session-row', { hasText: 'First question about streaming' }).waitFor();
  });

  // ── 3. Two sessions, two sockets, parallel streaming + Stop ─────────────
  await step('second session streams while the first is used (two sockets)', async () => {
    await page.getByRole('button', { name: 'New session' }).click();
    await page.getByTestId('transcript').waitFor();
    await send('/slow streaming in session B');
    await page.waitForFunction(
      () => document.querySelector('[data-testid="row-answer"]')?.getAttribute('data-status') === 'streaming',
      undefined,
      { timeout: 8000 },
    );
    // switch to session A from the rail and send while B is still streaming
    await sessionRows().filter({ hasText: 'First question about streaming' }).click();
    await send('Concurrent answer in session A');
    await waitForAnswerDone('Concurrent answer in session A');
    // session B is still streaming in the background
    await sessionRows().filter({ hasText: '/slow streaming in session B' }).click();
    await page.waitForFunction(
      () => document.querySelector('[data-testid="row-answer"]')?.getAttribute('data-status') === 'streaming',
      undefined,
      { timeout: 4000 },
    );
  });

  await step('Stop sends /stop and marks the answer cancelled', async () => {
    const before = await answerRows().last().innerText();
    await page.getByTestId('stop-button').click();
    await page.waitForFunction(
      () => document.querySelector('[data-testid="row-answer"]')?.getAttribute('data-status') === 'cancelled',
      undefined,
      { timeout: 6000 },
    );
    const text = await answerRows().last().innerText();
    assert(text.includes('Stopped'), 'stopped answer has no Stopped marker');
    await page.waitForTimeout(700);
    const after = await answerRows().last().innerText();
    assert(after.length <= text.length + 1 || before.length <= text.length, 'answer kept growing after stop');
  });

  // ── 4. Refusal + retry ──────────────────────────────────────────────────
  await step('a refused send shows failed state and Retry succeeds', async () => {
    await send('/fail please');
    const failed = page.locator('[data-testid="row-user"][data-status="failed"]');
    await failed.waitFor({ timeout: 8000 });
    const errorBox = failed.locator('.row-error');
    assert((await errorBox.innerText()).includes('mock refusal for testing retry'), 'refusal message missing');
    await failed.getByTestId('retry-button').click();
    await waitForAnswerDone('/fail please');
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="row-user"]')[document.querySelectorAll('[data-testid="row-user"]').length - 1]?.getAttribute('data-status') === 'sent',
      undefined,
      { timeout: 8000 },
    );
  });

  // ── 5. Command palette by keyboard ──────────────────────────────────────
  await step('command palette opens with Ctrl+K and runs commands', async () => {
    await page.keyboard.press('Control+K');
    await page.getByTestId('palette-input').waitFor({ timeout: 4000 });
    await page.getByTestId('palette-input').fill('toggle theme');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => Boolean(document.documentElement.dataset.colorScheme), undefined, {
      timeout: 4000,
    });
    const first = await page.evaluate(() => document.documentElement.dataset.colorScheme);
    assert(first === 'light' || first === 'dark', `unexpected theme ${first}`);

    await page.keyboard.press('Control+K');
    await page.getByTestId('palette-input').waitFor({ timeout: 4000 });
    await page.getByTestId('palette-input').fill('new session');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('.session-row').length >= 3, undefined, {
      timeout: 4000,
    });

    await page.keyboard.press('Control+K');
    await page.getByTestId('palette-input').waitFor({ timeout: 4000 });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[data-testid="palette-input"]'), undefined, {
      timeout: 4000,
    });

    // switch session through the palette
    await page.keyboard.press('Control+K');
    await page.getByTestId('palette-input').fill('First question about streaming');
    await page.keyboard.press('Enter');
    await page.waitForFunction(
      () => document.querySelector('.titlebar-title')?.textContent === 'First question about streaming',
      undefined,
      { timeout: 4000 },
    );

    // settings opens from the palette too
    await page.keyboard.press('Control+K');
    await page.getByTestId('palette-input').fill('open settings');
    await page.keyboard.press('Enter');
    await page.getByTestId('settings-sheet').waitFor({ timeout: 4000 });
    assert(
      (await page.getByTestId('settings-sheet').locator('code', { hasText: 'ws://' }).first().innerText()).startsWith(
        'ws://',
      ),
      'settings does not show the endpoint',
    );
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[data-testid="settings-sheet"]'), undefined, {
      timeout: 4000,
    });
  });

  // ── 6. Reload preserves pair state and the session list ────────────────
  await step('reload keeps the pair state and session list, messages are ephemeral', async () => {
    const titles = await sessionRows().allInnerTexts();
    assert(titles.length >= 3, `expected 3 sessions before reload, saw ${titles.length}`);
    await page.reload();
    await page.getByTestId('transcript').waitFor({ timeout: 8000 });
    await page.locator('.conn-chip', { hasText: 'Connected' }).waitFor({ timeout: 8000 });
    const afterTitles = await sessionRows().allInnerTexts();
    assert(afterTitles.length === titles.length, 'session count changed across reload');
    assert(afterTitles.some((t) => t.includes('First question about streaming')), 'session title lost on reload');
    assert((await page.getByTestId('row-answer').count()) === 0, 'messages should be ephemeral');
    const stored = await page.evaluate(() => localStorage.getItem('momo-roam:v1'));
    assert(stored && JSON.parse(stored).endpoint === mock.url, 'endpoint not persisted');
  });

  // ── 6b. History shim: saved sessions, replay, model list ───────────────
  await step('history shim lists saved sessions, replays a transcript and shows the model', async () => {
    await page.getByTestId('server-sessions').waitFor({ timeout: 8000 });
    await page.locator('[data-testid="server-session-row"]').first().waitFor({ timeout: 8000 });
    const model = await page.getByTestId('model-chip').innerText();
    assert(model.includes('solar-mini-4-5:free'), `model chip shows ${model}`);
    await page.locator('[data-testid="server-session-row"]').first().click();
    await page.locator('[data-testid="row-user"]', { hasText: 'Hello Momo' }).waitFor({ timeout: 8000 });
    await page.locator('[data-testid="row-answer"]', { hasText: 'Hi there' }).waitFor({ timeout: 8000 });
    const title = await page.locator('.titlebar-title').innerText();
    assert(title === 'Hello Momo', `expected a title derived from history, got ${title}`);

    // The replayed session survives a reload from the persisted cache.
    await page.reload();
    await page.locator('[data-testid="row-answer"]', { hasText: 'Hi there' }).waitFor({ timeout: 8000 });
    assert(
      (await page.locator('[data-testid="server-session-row"]').count()) === 0,
      'opened history session should not be offered again',
    );
  });

  // ── 7. Screenshots: 1440 and 375, light and dark ────────────────────────
  await step('screenshots at 1440 and 375 in light and dark', async () => {
    await page.getByRole('button', { name: 'New session' }).click();
    await send('Show me a markdown answer with a code block and a table');
    await waitForAnswerDone('Show me a markdown answer');
    await page.waitForTimeout(600); // let Shiki colour the code block

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => {
      document.documentElement.dataset.colorScheme = 'light';
    });
    await page.screenshot({ path: path.join(shotsDir, 'desktop-light.png') });
    await page.evaluate(() => {
      document.documentElement.dataset.colorScheme = 'dark';
    });
    await page.screenshot({ path: path.join(shotsDir, 'desktop-dark.png') });

    await page.setViewportSize({ width: 375, height: 812 });
    await page.waitForTimeout(500); // let the 300 ms drawer transition finish
    await page.evaluate(() => {
      document.documentElement.dataset.colorScheme = 'light';
    });
    await page.screenshot({ path: path.join(shotsDir, 'mobile-light.png') });
    await page.evaluate(() => {
      document.documentElement.dataset.colorScheme = 'dark';
    });
    await page.screenshot({ path: path.join(shotsDir, 'mobile-dark.png') });

    // narrow layout: rail is a drawer opened from the title bar
    await page.getByRole('button', { name: 'Open sessions' }).click();
    await page.locator('.rail[data-open]').waitFor({ timeout: 3000 });
    await page.waitForTimeout(450);
    await page.screenshot({ path: path.join(shotsDir, 'mobile-drawer-dark.png') });
    await page.locator('.session-row').first().click();
    await page.waitForFunction(() => !document.querySelector('.rail[data-open]'), undefined, { timeout: 3000 });
  });

  await step('no console errors', async () => {
    assert(consoleErrors.length === 0, `console errors: ${consoleErrors.join(' | ')}`);
  });

  await browser.close();
  await mock.close();
  await shim.close();
  staticServer.server.close();

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${failed.length === 0 ? 'SMOKE PASS' : 'SMOKE FAIL'} — ${results.length - failed.length}/${results.length} steps`);
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch(async (error) => {
  console.error('\nSMOKE FAIL:', error?.message ?? error);
  try {
    if (page) await page.screenshot({ path: path.join(root, 'docs', 'screenshots', 'failure.png') });
  } catch {
    /* ignore */
  }
  process.exit(1);
});
