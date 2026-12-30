#!/usr/bin/env node
// Live browser check against a real Momo web channel (nothing mocked).
//
//   nullclaw gateway &   # or `momo gateway`
//   node scripts/live-check.mjs --url ws://127.0.0.1:32123/ws-<secret> \
//        [--prompt "Reply with a haiku about sockets"] [--screenshot docs/screenshots/live-desktop.png]
//
// Pairs from a fresh browser, sends one message through the composer, waits for the
// final answer and reports chunk-derived text vs final text and elapsed time.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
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
    prompt: 'Reply with a haiku about sockets.',
    screenshot: path.join(root, 'docs', 'screenshots', 'live-desktop.png'),
    timeout: 90000,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url') args.url = argv[++i];
    else if (a === '--prompt') args.prompt = argv[++i];
    else if (a === '--screenshot') args.screenshot = argv[++i];
    else if (a === '--timeout') args.timeout = Number(argv[++i]);
  }
  if (!args.url) throw new Error('pass --url ws://127.0.0.1:32123/ws-<secret>');
  return args;
}

function startStatic(dir) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    let filePath = path.join(dir, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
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
    server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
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
  await page.getByRole('button', { name: 'Connect' }).click();
  await page.locator('.conn-chip', { hasText: 'Connected' }).waitFor({ timeout: 15000 });
  console.log(`paired in ${Date.now() - started} ms`);

  const composer = page.getByTestId('composer-input');
  await composer.fill(args.prompt);
  await composer.press('Enter');
  await page.waitForFunction(
    () => {
      const row = document.querySelector('[data-testid="row-answer"]');
      return row && row.getAttribute('data-status') !== 'streaming';
    },
    undefined,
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
