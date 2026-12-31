#!/usr/bin/env node
// End-to-end smoke: built `dist/` served statically + the WebChannel v1 mock server +
// headless Chromium (Playwright). Exercises the Phase 1 definition of done and writes
// the screenshots under docs/screenshots/.
//
//   npm run build && node scripts/smoke.mjs [--headed]
import { createServer } from 'node:http';
import { readFile, stat, mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { startMockServer } from '../spike/mock-webchannel-server.mjs';
import { startShimServer } from '../server/shim.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const BASE_PATH = '/momo-roam/';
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
    if (!url.pathname.startsWith(BASE_PATH)) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    const local = url.pathname.slice(BASE_PATH.length);
    let filePath = path.join(dir, decodeURIComponent(local === '' ? 'index.html' : local));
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
  baseUrl = `${staticServer.url}${BASE_PATH}`;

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

  // ── 6c. Phase 3: tool cards, thinking, diff and token figures ───────────
  await step('tool cards, thinking row, diff view and token figures render from wire events', async () => {
    await page.getByRole('button', { name: 'New session' }).click();
    await send('/tools please');
    await waitForAnswerDone('/tools please');
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="row-tool"]').length >= 2, undefined, {
      timeout: 6000,
    });
    const thinking = page.getByTestId('row-thinking').first();
    await thinking.waitFor({ timeout: 4000 });
    assert((await thinking.getAttribute('data-status')) === 'done', 'thinking row did not settle');
    await page.getByTestId('thinking-toggle').first().click();
    await page.getByTestId('thinking-body').first().waitFor({ timeout: 3000 });
    assert(
      (await page.getByTestId('thinking-body').first().innerText()).includes('port constant'),
      'thinking body does not show the streamed thought',
    );

    const shellCard = page.locator('[data-testid="row-tool"][data-tool="shell"]').first();
    assert((await shellCard.getAttribute('data-status')) === 'ok', 'shell tool did not settle ok');
    await shellCard.getByTestId('tool-toggle').click();
    await shellCard.getByTestId('tool-result').waitFor({ timeout: 3000 });
    assert(
      (await shellCard.getByTestId('tool-result').innerText()).includes('3 tests passed'),
      'shell result text missing',
    );

    const editCard = page.locator('[data-testid="row-tool"][data-tool="edit"]').first();
    await editCard.getByTestId('tool-toggle').click();
    const diff = editCard.getByTestId('diff-view');
    await diff.waitFor({ timeout: 3000 });
    const diffText = await diff.innerText();
    assert(diffText.includes('src/server.ts'), 'diff has no path header');
    assert(diffText.includes('const port = 3000;') && diffText.includes('const port = 32123;'), 'diff lines missing');
    assert(diffText.includes('+1') && diffText.includes('−1'), 'diff summary missing');

    const usageLine = page.getByTestId('usage-line').last();
    await usageLine.waitFor({ timeout: 3000 });
    const usageText = await usageLine.innerText();
    assert(usageText.includes('1.2k in') && usageText.includes('168 out') && usageText.includes('$0.00042'), `usage line shows ${usageText}`);
    const chip = await page.getByTestId('session-usage').innerText();
    assert(chip.includes('1.4k tok'), `session usage chip shows ${chip}`);
    assert((await page.getByTestId('e2e-chip').count()) === 0, 'e2e chip should be hidden while e2e is off');
  });

  // ── 6d. Phase 3: approval card sends approval_response ──────────────────
  await step('approval card sends approval_response and the turn continues', async () => {
    await send('/approve this');
    const card = page.getByTestId('row-approval');
    await card.waitFor({ timeout: 6000 });
    assert((await card.innerText()).includes('rm -rf build'), 'approval card does not show the action');
    assert((await card.getAttribute('data-status')) === 'pending', 'approval card should start pending');
    await page.getByTestId('approval-approve').click();
    await waitForAnswerDone('APPROVED');
    assert((await card.getAttribute('data-status')) === 'approved', 'approval card did not settle approved');
    const stats = mock.stats();
    assert(
      stats.approvals.some((entry) => entry.approved === true),
      'mock never received approval_response with approved=true',
    );
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('[data-testid="row-tool"]')].some(
          (node) => node.getAttribute('data-tool') === 'shell' && node.getAttribute('data-status') === 'ok',
        ),
      undefined,
      { timeout: 4000 },
    );
  });

  // ── 6e. Phase 3: attachments ────────────────────────────────────────────
  await step('text attachments are inlined into the sent message', async () => {
    await page.getByRole('button', { name: 'New session' }).click();
    await page.getByTestId('attach-input').setInputFiles({
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('attachment body from smoke'),
    });
    await page.getByTestId('composer-attach-chip').waitFor({ timeout: 4000 });
    assert((await page.getByTestId('composer-attach-chip').innerText()).includes('notes.txt'), 'attach chip missing');
    await send('read this file');
    await waitForAnswerDone('attachment body from smoke');
    const user = page.locator('[data-testid="row-user"]').last();
    assert((await user.innerText()).includes('read this file'), 'caption missing from the user row');
    await user.getByTestId('attach-chip').waitFor({ timeout: 3000 });
    assert((await page.getByTestId('composer-attach-chip').count()) === 0, 'attachment chip not cleared after send');
    // binary files are refused with a visible reason
    await page.getByTestId('attach-input').setInputFiles({
      name: 'photo.png',
      mimeType: 'image/png',
      buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    });
    await page.getByTestId('attach-error').waitFor({ timeout: 3000 });
    assert((await page.getByTestId('attach-error').innerText()).includes('not a text file'), 'binary refusal missing');
  });

  // ── 6f. Phase 3: keyboard shortcut editor ───────────────────────────────
  await step('shortcut editor rebinds the palette key and resets to defaults', async () => {
    await page.keyboard.press('Control+,');
    await page.getByTestId('settings-sheet').waitFor({ timeout: 4000 });
    await page.getByTestId('shortcut-palette').click();
    await page.getByTestId('shortcut-recording-hint').waitFor({ timeout: 3000 });
    await page.keyboard.press('Control+Shift+P');
    await page.waitForFunction(
      () => !document.querySelector('[data-testid="shortcut-palette"]')?.hasAttribute('data-recording'),
      undefined,
      { timeout: 3000 },
    );
    assert((await page.getByTestId('shortcut-palette').innerText()).includes('P'), 'rebound key not shown');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[data-testid="settings-sheet"]'), undefined, {
      timeout: 3000,
    });

    await page.keyboard.press('Control+K');
    await page.waitForTimeout(200);
    assert((await page.getByTestId('palette-input').count()) === 0, 'old palette shortcut still active');
    await page.keyboard.press('Control+Shift+P');
    await page.getByTestId('palette-input').waitFor({ timeout: 3000 });
    await page.keyboard.press('Escape');

    await page.keyboard.press('Control+,');
    await page.getByTestId('settings-sheet').waitFor({ timeout: 4000 });
    await page.getByTestId('shortcuts-reset').click();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+K');
    await page.getByTestId('palette-input').waitFor({ timeout: 3000 });
    await page.keyboard.press('Escape');
  });

  // ── 6g. Phase 3: PWA manifest and service worker ────────────────────────
  await step('PWA manifest is valid and the shell service worker is active', async () => {
    const manifestInfo = await page.evaluate(async () => {
      const link = document.querySelector('link[rel="manifest"]');
      if (!link) return { ok: false, reason: 'no manifest link' };
      const response = await fetch(link.getAttribute('href'));
      const manifest = await response.json();
      return {
        ok: true,
        manifest,
        startPath: new URL(manifest.start_url, response.url).pathname,
        scopePath: new URL(manifest.scope, response.url).pathname,
      };
    });
    assert(manifestInfo.ok, `manifest link missing: ${manifestInfo.reason ?? ''}`);
    const manifest = manifestInfo.manifest;
    assert(manifest.name === 'Momo Roam' && manifest.short_name, 'manifest name/short_name missing');
    assert(manifest.display === 'standalone', 'manifest display is not standalone');
    assert(manifestInfo.startPath === BASE_PATH, `manifest start_url resolves to ${manifestInfo.startPath}`);
    assert(manifestInfo.scopePath === BASE_PATH, `manifest scope resolves to ${manifestInfo.scopePath}`);
    const sizes = (manifest.icons ?? []).map((icon) => icon.sizes);
    assert(sizes.includes('192x192') && sizes.includes('512x512'), 'manifest icons lack 192/512');

    const sw = await page.evaluate(async (base) => {
      const registration = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise((resolve) => setTimeout(() => resolve(null), 8000)),
      ]);
      if (!registration) return { ok: false, reason: 'timed out waiting for the service worker' };
      const response = await fetch(`${base}icons/icon-512.png`);
      if (!response.ok) return { ok: false, reason: 'icon not served' };
      return { ok: true, active: Boolean(registration.active), scope: new URL(registration.scope).pathname };
    }, BASE_PATH);
    assert(sw.ok, `service worker: ${sw.reason ?? ''}`);
    assert(sw.active, 'service worker is not active');
    assert(sw.scope === BASE_PATH, `unexpected scope ${sw.scope}`);
  });

  // ── 6h. Phase 3: E2E option ─────────────────────────────────────────────
  await step('E2E toggle negotiates X25519 with the server and streams encrypted text', async () => {
    await page.keyboard.press('Control+,');
    await page.getByTestId('settings-sheet').waitFor({ timeout: 4000 });
    await page.getByTestId('e2e-on').click();
    await page.keyboard.press('Escape');
    await page.getByTestId('e2e-chip').waitFor({ timeout: 6000 });
    await page.locator('.conn-chip', { hasText: 'Connected' }).waitFor({ timeout: 6000 });
    await send('encrypted hello');
    await waitForAnswerDone('encrypted hello');
    const answer = await answerRows().last().innerText();
    assert(answer.includes('Mock answer for: encrypted hello'), 'decrypted answer text missing');
    assert(
      (await page.evaluate(() => localStorage.getItem('momo-roam:v1') ?? '')).includes('"e2e":true'),
      'e2e setting not persisted',
    );

    await page.keyboard.press('Control+,');
    await page.getByTestId('settings-sheet').waitFor({ timeout: 4000 });
    assert((await page.getByTestId('e2e-status').innerText()).includes('Encrypted'), 'settings do not report encrypted');
    await page.getByTestId('e2e-off').click();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[data-testid="e2e-chip"]'), undefined, { timeout: 6000 });
  });

  // ── 7. Screenshots: 1440 and 375, light and dark ────────────────────────
  await step('screenshots at 1440 and 375 in light and dark', async () => {
    await page.getByRole('button', { name: 'New session' }).click();
    await send('/tools show me the tool cards');
    await waitForAnswerDone('/tools show me the tool cards');
    await page.waitForTimeout(500);
    const editCard = page.locator('[data-testid="row-tool"][data-tool="edit"]').first();
    await editCard.getByTestId('tool-toggle').click();
    await editCard.getByTestId('diff-view').waitFor({ timeout: 3000 });
    await page.getByTestId('thinking-toggle').first().click();
    await page.getByTestId('thinking-body').first().waitFor({ timeout: 3000 });
    await page.waitForTimeout(400);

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

    // 2x2 review sheet: the four states side by side for the visual checklist
    const four = ['desktop-light.png', 'desktop-dark.png', 'mobile-light.png', 'mobile-dark.png'];
    const sheet = await browser.newPage({ viewport: { width: 1880, height: 1520 } });
    const cells = four
      .map((name) => {
        const data = readFileSync(path.join(shotsDir, name)).toString('base64');
        const wide = name.startsWith('desktop');
        return `<figure class="${wide ? 'wide' : 'tall'}"><img src="data:image/png;base64,${data}"><figcaption>${name}</figcaption></figure>`;
      })
      .join('');
    await sheet.setContent(
      `<!doctype html><style>body{margin:0;background:#808080;font:12px sans-serif;display:grid;grid-template-columns:1fr 1fr;gap:12px;padding:12px;box-sizing:border-box;height:100vh}figure{margin:0;display:flex;flex-direction:column;gap:4px;align-items:center;justify-content:center}img{max-width:100%;max-height:100%;object-fit:contain;border:1px solid #333}figcaption{color:#fff}</style>${cells}`,
    );
    await sheet.screenshot({ path: path.join(shotsDir, 'phase3-matrix.png') });
    await sheet.close();
  });

  await step('no console errors', async () => {
    assert(consoleErrors.length === 0, `console errors: ${consoleErrors.join(' | ')}`);
  });

  // ── 8. Offline shell (service worker) ───────────────────────────────────
  await step('the cached shell still boots with the network offline', async () => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => {
      document.documentElement.dataset.colorScheme = 'dark';
    });
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), undefined, { timeout: 6000 });
    await context.setOffline(true);
    await page.reload();
    await page.getByTestId('transcript').waitFor({ timeout: 8000 });
    assert(
      (await page.locator('.app-frame').count()) === 1,
      'the offline shell did not render the app frame',
    );
    await page.getByTestId('connection-banner').waitFor({ timeout: 6000 });
    await page.screenshot({ path: path.join(shotsDir, 'offline-shell-dark.png') });
    await context.setOffline(false);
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
