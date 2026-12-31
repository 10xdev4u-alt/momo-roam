#!/usr/bin/env node
// Lighthouse PWA / installability audit against the built shell.
//   npm run build && node scripts/lighthouse.mjs [--out /tmp/lighthouse.json]
// Boots a static server for dist/ (no mock WS needed — the pair screen is the shell),
// runs `npx lighthouse@11` headlessly with the PWA category and prints the installability checks.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const BASE_PATH = '/momo-roam/';
const outArgIndex = process.argv.indexOf('--out');
const outPath = outArgIndex > 0 ? process.argv[outArgIndex + 1] : path.join(root, '.lighthouse-report.json');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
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
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, url: `http://127.0.0.1:${server.address().port}${BASE_PATH}` });
    });
  });
}

if (!existsSync(path.join(dist, 'index.html'))) throw new Error('run `npm run build` first');

const { server, url } = await startStatic(dist);
const chromePath = process.env.CHROMIUM_PATH || (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);
const lighthouseArgs = [
  '-y',
  'lighthouse@11',
  url,
  '--only-categories=pwa',
  '--quiet',
  '--chrome-flags=--headless=new --no-sandbox --disable-gpu',
  '--output=json',
  `--output-path=${outPath}`,
];
const run = promisify(execFile);
try {
  // Async: this process must keep serving dist/ while Lighthouse navigates.
  await run('npx', lighthouseArgs, {
    encoding: 'utf8',
    env: { ...process.env, CHROME_PATH: chromePath ?? process.env.CHROME_PATH ?? '' },
    timeout: 240_000,
  });
} catch (error) {
  throw new Error(`lighthouse failed: ${String(error.stderr ?? error.message).split('\n').slice(-6).join('\n')}`);
} finally {
  server.close();
}

const report = JSON.parse(await readFile(outPath, 'utf8'));
const audits = report.audits ?? {};
console.log(`\nPWA category score: ${report.categories?.pwa?.score}`);
const interesting = Object.entries(audits).filter(([id]) => /installable|service-worker|manifest|viewport|theme-color/.test(id));
for (const [id, audit] of interesting) {
  const score = audit.score === 1 ? 'PASS' : audit.score === null ? 'n/a ' : 'FAIL';
  console.log(`${score}  ${id}${audit.score === 1 ? '' : ` — ${audit.title}`}`);
}
const failed = interesting.filter(([, audit]) => audit.score === 0);
process.exit(failed.length === 0 ? 0 : 1);
