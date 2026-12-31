#!/usr/bin/env node
// Live browser check against a real Momo web channel (nothing mocked).
//
//   nullclaw gateway &   # or `momo gateway`
//   node scripts/live-check.mjs --url ws://127.0.0.1:32123/ws-<secret> \
//        [--shim http://127.0.0.1:32124] \
//        [--prompt "Reply with a haiku about sockets"] [--screenshot docs/screenshots/live-desktop.png]
//
// Pairs from a fresh browser, sends one message through the composer, waits for the
// final answer and reports chunk-derived text vs final text and elapsed time.
// With --shim it also replays a saved session from the history shim and continues it on the wire.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const BASE_PATH = '/momo-roam/';
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
};

function parseArgs(argv) {
  const args = {
    url: process.env.MOMO_WS_URL || '',
    shim: process.env.MOMO_ROAM_SHIM_URL || '',
    prompt: 'Reply with a haiku about sockets.',
    screenshot: path.join(root, 'docs', 'screenshots', 'live-desktop.png'),
    timeout: 90000,
    e2e: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url') args.url = argv[++i];
    else if (a === '--shim') args.shim = argv[++i];
    else if (a === '--prompt') args.prompt = argv[++i];
    else if (a === '--screenshot') args.screenshot = argv[++i];
    else if (a === '--timeout') args.timeout = Number(argv[++i]);
    else if (a === '--e2e') args.e2e = true;
  }
  if (!args.url) throw new Error('pass --url ws://127.0.0.1:32123/ws-<secret>');
  return args;
}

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
    if (!info || info.isDirectory()) filePath = path.join(dir, 'index.html');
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
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, url: `http://127.0.0.1:${server.address().port}${BASE_PATH}` }),
    );
  });
}

const args = parseArgs(process.argv.slice(2));
const staticServer = await startStatic(dist);
const executablePath = process.env.CHROMIUM_PATH || (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);
const browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox'] });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();

const errors = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));

const started = Date.now();
try {
  await page.goto(staticServer.url);
  await page.getByLabel('WebSocket endpoint').fill(args.url);
  if (args.shim) await page.getByLabel(/History shim/).fill(args.shim);
  await page.getByRole('button', { name: 'Connect' }).click();
  await page.locator('.conn-chip', { hasText: 'Connected' }).waitFor({ timeout: 15000 });
  console.log(`paired in ${Date.now() - started} ms`);

  if (args.shim) {
    await page.getByTestId('model-chip').waitFor({ timeout: 15000 });
    const model = await page.getByTestId('model-chip').innerText();
    console.log(`model chip: ${model}`);
    const serverRow = page.locator('[data-testid="server-session-row"]').first();
    await serverRow.waitFor({ timeout: 15000 });
    const serverRows = await page.locator('[data-testid="server-session-row"]').count();
    console.log(`shim listed ${serverRows} saved session(s); opening "${(await serverRow.innerText()).trim()}"`);
    await serverRow.click();
    await page.locator('[data-testid="row-user"]').first().waitFor({ timeout: 15000 });
    await page.locator('[data-testid="row-answer"]').first().waitFor({ timeout: 15000 });
    const replayedUsers = await page.locator('[data-testid="row-user"]').count();
    const replayedAnswers = await page.locator('[data-testid="row-answer"]').count();
    const replayedTitle = await page.locator('.titlebar-title').innerText();
    const firstReplay = await page.locator('[data-testid="row-user"]').first().innerText();
    console.log(
      `replayed ${replayedUsers} user / ${replayedAnswers} answer rows, title "${replayedTitle}": ${firstReplay.split('\n')[0]}`,
    );
    await page.screenshot({ path: args.screenshot.replace(/\.png$/, '-history.png') });
  }

  if (args.e2e) {
    await page.keyboard.press('Control+,');
    await page.getByTestId('settings-sheet').waitFor({ timeout: 5000 });
    await page.getByTestId('e2e-on').click();
    await page.keyboard.press('Escape');
    await page.getByTestId('e2e-chip').waitFor({ timeout: 8000 });
    await page.locator('.conn-chip', { hasText: 'Connected' }).waitFor({ timeout: 8000 });
    console.log('E2E negotiated with the server (e2e chip shown)');
  }

  const composer = page.getByTestId('composer-input');
  const answersBefore = await page.locator('[data-testid="row-answer"]').count();
  await composer.fill(args.prompt);
  await composer.press('Enter');
  await page.waitForFunction(
    (before) => {
      const rows = [...document.querySelectorAll('[data-testid="row-answer"]')];
      const last = rows[rows.length - 1];
      return rows.length > before && last && last.getAttribute('data-status') !== 'streaming';
    },
    answersBefore,
    { timeout: args.timeout },
  );
  const status = await page.locator('[data-testid="row-answer"]').last().getAttribute('data-status');
  const answer = await page.locator('[data-testid="row-answer"] .answer-body').last().innerText();
  await page.screenshot({ path: args.screenshot });
  console.log(`answer (${Date.now() - started} ms, status=${status}, ${answer.length} chars):\n${answer.slice(0, 400)}`);
  if (status !== 'done' || answer.trim().length === 0) throw new Error(`unexpected answer state: ${status}`);
  if (errors.length) throw new Error(`console errors: ${errors.join(' | ')}`);
  console.log('LIVE PASS');
} catch (error) {
  console.error('LIVE FAIL:', error?.message ?? error);
  try {
    await page.screenshot({ path: path.join(root, 'docs', 'screenshots', 'live-failure.png') });
  } catch {
    /* ignore */
  }
  process.exitCode = 1;
} finally {
  await browser.close();
  staticServer.server.close();
}
