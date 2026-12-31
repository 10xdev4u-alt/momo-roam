#!/usr/bin/env node
// Momo Roam history shim.
//
// A read-only HTTP front for the session store Momo already exposes through its CLI:
//   momo history list --json
//   momo history show <session_id> --json
//   momo models summary --json
//
// It shells the `momo` binary with an argv array (no shell), binds to loopback by default,
// and never returns credentials (models summary only reports `has_key`).
//
//   node server/shim.mjs [--host 127.0.0.1] [--port 32124] [--momo momo] [--origin http://localhost:5173]
//                         [--base /momo-roam-shim]
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const DEFAULT_TIMEOUT_MS = 8000;
const SESSION_ID_RE = /^[A-Za-z0-9_.:@-]{1,160}$/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

export function deriveUiSessionId(sessionId) {
  const match = /^agent:[^:]+:web:direct:(.+)$/.exec(sessionId);
  return match ? match[1] : sessionId;
}

/** Pull the JSON document out of momo stdout, which may carry `info(...)` log lines first. */
export function extractJson(text) {
  const source = String(text ?? '');
  const lines = source.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line.startsWith('{') && !line.startsWith('[')) continue;
    try {
      return JSON.parse(line);
    } catch {
      /* pretty-printed or trailing output: keep scanning */
    }
    const tail = lines.slice(i).join('\n').trim();
    try {
      return JSON.parse(tail);
    } catch {
      /* keep scanning */
    }
  }
  const start = source.indexOf('{');
  const end = source.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      return JSON.parse(source.slice(start, end + 1));
    } catch {
      /* fall through */
    }
  }
  throw new Error('momo did not return JSON');
}

export function defaultRunMomo(bin, args, timeoutMs = DEFAULT_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error) {
        let detail = String(stderr ?? '').trim();
        try {
          const parsed = extractJson(stdout);
          if (parsed?.error?.message) detail = parsed.error.message;
        } catch {
          /* use stderr or the exec error */
        }
        reject(new Error(detail || error.message));
        return;
      }
      resolve(String(stdout ?? ''));
    });
  });
}

function normalizeBase(value) {
  const raw = String(value ?? '').trim();
  if (!raw || raw === '/') return '';
  const withSlash = raw.startsWith('/') ? raw : `/${raw}`;
  return withSlash.endsWith('/') ? withSlash.slice(0, -1) : withSlash;
}

function parseOriginList(value) {
  const list = String(value ?? '*')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  return list.length > 0 ? list : ['*'];
}

function intParam(url, name, { def, min, max }) {
  const raw = url.searchParams.get(name);
  if (raw === null || raw === '') return def;
  if (!/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) return null;
  return value;
}

function sessionIdParam(url) {
  const raw = url.searchParams.get('session_id');
  if (!raw) return null;
  if (raw.startsWith('-') || !SESSION_ID_RE.test(raw)) return null;
  return raw;
}

function normalizeSession(info) {
  const sessionId = typeof info?.session_id === 'string' ? info.session_id : '';
  return {
    session_id: sessionId,
    ui_session_id: deriveUiSessionId(sessionId),
    message_count: typeof info?.message_count === 'number' ? info.message_count : 0,
    first_message_at: typeof info?.first_message_at === 'string' ? info.first_message_at : null,
    last_message_at: typeof info?.last_message_at === 'string' ? info.last_message_at : null,
  };
}

function normalizeMessage(message) {
  return {
    role: typeof message?.role === 'string' ? message.role : '',
    content: typeof message?.content === 'string' ? message.content : '',
    created_at: typeof message?.created_at === 'string' ? message.created_at : null,
  };
}

function normalizeModels(summary) {
  const providers = Array.isArray(summary?.providers) ? summary.providers : [];
  return {
    default_provider: typeof summary?.default_provider === 'string' ? summary.default_provider : '',
    default_model: typeof summary?.default_model === 'string' ? summary.default_model : '',
    providers: providers
      .filter((provider) => provider && typeof provider.name === 'string')
      .map((provider) => ({ name: provider.name, has_key: Boolean(provider.has_key) })),
  };
}

export function startShimServer(options = {}) {
  const momoBin = options.momoBin ?? process.env.MOMO_BIN ?? 'momo';
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const origins = parseOriginList(options.origins ?? process.env.MOMO_ROAM_SHIM_ORIGIN ?? '*');
  const runMomo = options.runMomo ?? ((args) => defaultRunMomo(momoBin, args, timeoutMs));
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 32124;
  const base = normalizeBase(options.base ?? process.env.MOMO_ROAM_SHIM_BASE ?? '');
  let versionPromise = null;

  const momoVersion = () => {
    if (!versionPromise) {
      versionPromise = runMomo(['--version'])
        .then((out) => String(out).trim().split(/\r?\n/)[0] ?? '')
        .catch(() => '');
    }
    return versionPromise;
  };

  const server = createServer(async (req, res) => {
    const requestOrigin = req.headers.origin;
    const allowedOrigin = origins.includes('*') ? '*' : origins.includes(requestOrigin) ? requestOrigin : null;

    const send = (status, body, headers = {}) => {
      const payload = JSON.stringify(body);
      const baseHeaders = {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        ...headers,
      };
      if (allowedOrigin) {
        baseHeaders['access-control-allow-origin'] = allowedOrigin;
        if (allowedOrigin !== '*') baseHeaders.vary = 'Origin';
      }
      res.writeHead(status, baseHeaders);
      res.end(payload);
    };
    const fail = (status, code, message) => send(status, { error: { code, message } });

    if (req.method === 'OPTIONS') {
      const headers = {
        'access-control-allow-methods': 'GET, OPTIONS',
        'access-control-allow-headers': 'accept, content-type',
        'access-control-max-age': '600',
      };
      res.writeHead(204, { ...headers, ...(allowedOrigin ? { 'access-control-allow-origin': allowedOrigin } : {}) });
      res.end();
      return;
    }
    if (req.method !== 'GET') {
      fail(405, 'method_not_allowed', 'Only GET is supported');
      return;
    }

    const url = new URL(req.url ?? '/', 'http://localhost');
    const pathname = base ? url.pathname.slice(base.length) || '/' : url.pathname;
    if (base && url.pathname !== base && !url.pathname.startsWith(`${base}/`)) {
      fail(404, 'not_found', `Unknown route: ${url.pathname}`);
      return;
    }
    try {
      if (pathname === '/health') {
        send(200, { ok: true, service: 'momo-roam-shim', momo: await momoVersion() });
        return;
      }

      if (pathname === '/sessions') {
        const limit = intParam(url, 'limit', { def: 50, min: 1, max: 200 });
        const offset = intParam(url, 'offset', { def: 0, min: 0, max: 10_000_000 });
        if (limit === null || offset === null) {
          fail(400, 'invalid_query', 'limit must be 1-200 and offset must be a non-negative integer');
          return;
        }
        const out = await runMomo(['history', 'list', '--limit', String(limit), '--offset', String(offset), '--json']);
        const parsed = extractJson(out);
        const sessions = (Array.isArray(parsed?.sessions) ? parsed.sessions : []).map(normalizeSession);
        send(200, {
          total: typeof parsed?.total === 'number' ? parsed.total : sessions.length,
          limit,
          offset,
          sessions,
        });
        return;
      }

      if (pathname === '/history') {
        const sessionId = sessionIdParam(url);
        if (!sessionId) {
          fail(400, 'invalid_session_id', 'session_id is required and must match [A-Za-z0-9_.:@-]{1,160}');
          return;
        }
        const limit = intParam(url, 'limit', { def: 100, min: 1, max: 500 });
        const offset = intParam(url, 'offset', { def: 0, min: 0, max: 10_000_000 });
        if (limit === null || offset === null) {
          fail(400, 'invalid_query', 'limit must be 1-500 and offset must be a non-negative integer');
          return;
        }
        const out = await runMomo([
          'history',
          'show',
          sessionId,
          '--limit',
          String(limit),
          '--offset',
          String(offset),
          '--json',
        ]);
        const parsed = extractJson(out);
        const messages = (Array.isArray(parsed?.messages) ? parsed.messages : []).map(normalizeMessage);
        send(200, {
          session_id: typeof parsed?.session_id === 'string' ? parsed.session_id : sessionId,
          ui_session_id: deriveUiSessionId(sessionId),
          total: typeof parsed?.total === 'number' ? parsed.total : messages.length,
          limit,
          offset,
          messages,
        });
        return;
      }

      if (pathname === '/models') {
        const out = await runMomo(['models', 'summary', '--json']);
        send(200, normalizeModels(extractJson(out)));
        return;
      }

      fail(404, 'not_found', `Unknown route: ${pathname}`);
    } catch (error) {
      fail(502, 'momo_cli_failed', error instanceof Error ? error.message : String(error));
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const address = server.address();
      const actualPort = typeof address === 'object' && address ? address.port : port;
      const url = `http://${host.includes(':') ? `[${host}]` : host}:${actualPort}`;
      resolve({
        server,
        url,
        host,
        port: actualPort,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

function parseArgs(argv) {
  const args = {
    host: '127.0.0.1',
    port: 32124,
    momo: process.env.MOMO_BIN || 'momo',
    origin: process.env.MOMO_ROAM_SHIM_ORIGIN || '*',
    base: process.env.MOMO_ROAM_SHIM_BASE || '',
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--host') args.host = argv[++i];
    else if (arg === '--port') args.port = Number(argv[++i]);
    else if (arg === '--momo') args.momo = argv[++i];
    else if (arg === '--origin') args.origin = argv[++i];
    else if (arg === '--base') args.base = argv[++i];
    else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node server/shim.mjs [--host 127.0.0.1] [--port 32124] [--momo momo] [--origin <url[,url]>] [--base /path]',
      );
      process.exit(0);
    } else {
      console.error(`Unknown option: ${arg}`);
      process.exit(2);
    }
  }
  if (!Number.isInteger(args.port) || args.port < 0 || args.port > 65535) {
    console.error('Invalid --port');
    process.exit(2);
  }
  args.base = normalizeBase(args.base);
  if (args.base && !/^\/[A-Za-z0-9._~/-]+$/.test(args.base)) {
    console.error('Invalid --base');
    process.exit(2);
  }
  return args;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  if (!LOOPBACK_HOSTS.has(args.host)) {
    console.warn(`warning: binding ${args.host}; the shim serves conversation history without authentication`);
  }
  const started = await startShimServer({
    host: args.host,
    port: args.port,
    momoBin: args.momo,
    origins: args.origin,
    base: args.base,
  });
  console.log(`momo-roam-shim listening on ${started.url}${args.base}`);
  const shutdown = () => {
    started.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
