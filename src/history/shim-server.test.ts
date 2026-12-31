// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const shimPath = path.join(repoRoot, 'server', 'shim.mjs');

const FAKE_MOMO = `#!/bin/sh
case "$1" in
  --version) echo "nullclaw dev";;
  history)
    case "$2" in
      list)
        echo "info(memory): memory plan resolved: backend=hybrid"
        echo '{"total":1,"limit":50,"offset":0,"sessions":[{"session_id":"agent:main:web:direct:s-abc","message_count":2,"first_message_at":"2026-12-31 04:43:31","last_message_at":"2026-12-31 04:43:31"}]}'
        ;;
      show)
        echo "info(memory): memory plan resolved: backend=hybrid"
        printf '{"session_id":"%s","total":2,"limit":100,"offset":0,"messages":[{"role":"user","content":"Hello Momo","created_at":"2026-12-31 04:43:31"},{"role":"assistant","content":"Hi there","created_at":"2026-12-31 04:43:32"}]}\\n' "$3"
        ;;
    esac
    ;;
  models)
    echo '{"default_provider":"custom:http://127.0.0.1:8686/v1","default_model":"custom:http://127.0.0.1:8686/v1/upstage/solar-mini-4-5:free","providers":[{"name":"custom:http://127.0.0.1:8686/v1","has_key":true}]}'
    ;;
esac
`;

let dir = '';
let shim: ChildProcess | undefined;
let baseUrl = '';

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'momo-roam-shim-'));
  const fake = path.join(dir, 'fake-momo');
  writeFileSync(fake, FAKE_MOMO);
  chmodSync(fake, 0o755);
  shim = spawn(process.execPath, [shimPath, '--port', '0', '--momo', fake], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  baseUrl = await new Promise<string>((resolve, reject) => {
    let out = '';
    let err = '';
    const timer = setTimeout(() => reject(new Error(`shim did not start: ${err}`)), 8000);
    shim!.stdout!.on('data', (chunk: Buffer) => {
      out += chunk.toString();
      const match = /listening on (http:\/\/\S+)/.exec(out);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    shim!.stderr!.on('data', (chunk: Buffer) => {
      err += chunk.toString();
    });
    shim!.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`shim exited with ${code}: ${err}`));
    });
  });
});

afterAll(async () => {
  shim?.kill('SIGTERM');
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('history shim server', () => {
  it('reports health and the momo version', async () => {
    const response = await fetch(`${baseUrl}/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, service: 'momo-roam-shim', momo: 'nullclaw dev' });
  });

  it('lists sessions with a derived ui_session_id despite momo log lines', async () => {
    const response = await fetch(`${baseUrl}/sessions?limit=10&offset=0`);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({
      total: 1,
      limit: 10,
      offset: 0,
      sessions: [
        {
          session_id: 'agent:main:web:direct:s-abc',
          ui_session_id: 's-abc',
          message_count: 2,
          first_message_at: '2026-12-31 04:43:31',
          last_message_at: '2026-12-31 04:43:31',
        },
      ],
    });
  });

  it('replays a session history', async () => {
    const response = await fetch(
      `${baseUrl}/history?session_id=${encodeURIComponent('agent:main:web:direct:s-abc')}`,
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.session_id).toBe('agent:main:web:direct:s-abc');
    expect(body.ui_session_id).toBe('s-abc');
    expect(body.total).toBe(2);
    expect(body.messages).toEqual([
      { role: 'user', content: 'Hello Momo', created_at: '2026-12-31 04:43:31' },
      { role: 'assistant', content: 'Hi there', created_at: '2026-12-31 04:43:32' },
    ]);
  });

  it('reports the model summary without credential values', async () => {
    const response = await fetch(`${baseUrl}/models`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      default_provider: 'custom:http://127.0.0.1:8686/v1',
      default_model: 'custom:http://127.0.0.1:8686/v1/upstage/solar-mini-4-5:free',
      providers: [{ name: 'custom:http://127.0.0.1:8686/v1', has_key: true }],
    });
  });

  it('rejects malformed query parameters and unknown routes', async () => {
    for (const url of [
      '/history?session_id=-flag',
      '/history?session_id=bad%20id',
      '/history',
      '/sessions?limit=0',
      '/sessions?offset=-1',
      '/nope',
    ]) {
      const response = await fetch(`${baseUrl}${url}`);
      expect(response.status, url).toBeGreaterThanOrEqual(400);
      const body = await response.json();
      expect(body.error?.code, url).toBeTruthy();
    }
    const post = await fetch(`${baseUrl}/sessions`, { method: 'POST' });
    expect(post.status).toBe(405);
  });

  it('answers CORS preflight for browsers on another origin', async () => {
    const response = await fetch(`${baseUrl}/sessions`, {
      method: 'OPTIONS',
      headers: { origin: 'http://127.0.0.1:5173' },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(response.headers.get('access-control-allow-methods')).toContain('GET');
  });
});

describe('history shim server behind a base path', () => {
  let scopedShim: ChildProcess | undefined;
  let scopedDir = '';
  let scopedUrl = '';

  beforeAll(async () => {
    scopedDir = mkdtempSync(path.join(tmpdir(), 'momo-roam-shim-base-'));
    const fake = path.join(scopedDir, 'fake-momo');
    writeFileSync(fake, FAKE_MOMO);
    chmodSync(fake, 0o755);
    scopedShim = spawn(process.execPath, [shimPath, '--port', '0', '--momo', fake, '--base', '/momo-roam-shim/'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    scopedUrl = await new Promise<string>((resolve, reject) => {
      let out = '';
      let err = '';
      const timer = setTimeout(() => reject(new Error(`shim did not start: ${err}`)), 8000);
      scopedShim!.stdout!.on('data', (chunk: Buffer) => {
        out += chunk.toString();
        const match = /listening on (http:\/\/\S+)/.exec(out);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
      scopedShim!.stderr!.on('data', (chunk: Buffer) => {
        err += chunk.toString();
      });
      scopedShim!.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`shim exited with ${code}: ${err}`));
      });
    });
  });

  afterAll(async () => {
    scopedShim?.kill('SIGTERM');
    if (scopedDir) rmSync(scopedDir, { recursive: true, force: true });
  });

  it('serves routes under the base and 404s outside it', async () => {
    expect(scopedUrl).toMatch(/\/momo-roam-shim$/);
    const health = await fetch(`${scopedUrl}/health`);
    expect(health.status).toBe(200);
    expect((await health.json()).ok).toBe(true);
    const sessions = await fetch(`${scopedUrl}/sessions?limit=10&offset=0`);
    expect(sessions.status).toBe(200);
    expect((await sessions.json()).sessions[0].ui_session_id).toBe('s-abc');
    const outside = await fetch(`${scopedUrl.replace('/momo-roam-shim', '')}/sessions`);
    expect(outside.status).toBe(404);
  });
});
