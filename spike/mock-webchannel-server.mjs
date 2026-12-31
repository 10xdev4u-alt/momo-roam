#!/usr/bin/env node
// Mock WebChannel v1 server for the Momo Roam spike, unit tests and smoke test.
//
// Speaks the subset of `spec/webchannel_v1.json` that Momo's `src/channels/web.zig`
// actually implements today (pairing_request -> pairing_result, user_message ->
// assistant_chunk* + assistant_final, error), plus the spec events the Phase 3 UI
// renders when a harness sends them (tool_call, tool_result, approval_request,
// approval_response) and the additive thinking/usage events. It also implements the
// `client_pub` E2E handshake exactly like web.zig (X25519 + ChaCha20-Poly1305).
//
// Usage:
//   node spike/mock-webchannel-server.mjs [--port 32123] [--path /ws-mock]
//        [--code 123456] [--strict-code] [--chunk-ms 45] [--chunks 14] [--quiet]
//
//   Message triggers (for the UI smoke test):
//     /fail…    refuse the first send, answer the retry
//     /slow…    stream 20 chunks at 180 ms each so Stop has time to act
//     /tools…   emit thinking, tool_call/tool_result pairs (shell + edit diff) and usage
//     /approve… emit approval_request and continue once approval_response arrives
import { createServer } from 'node:http';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  randomBytes,
} from 'node:crypto';
import { WebSocketServer } from 'ws';

const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');

function b64url(buffer) {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unb64url(text) {
  return Buffer.from(text.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

/** Mirrors web.zig deriveE2eSession: key = SHA-256("webchannel-e2e-v1" || X25519(agent, client)). */
function deriveServerE2eKey(clientPubB64) {
  const raw = unb64url(clientPubB64);
  if (raw.length !== 32) return null;
  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  const imported = createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, raw]),
    format: 'der',
    type: 'spki',
  });
  const shared = diffieHellman({ privateKey, publicKey: imported });
  const key = createHash('sha256').update('webchannel-e2e-v1').update(shared).digest();
  const der = publicKey.export({ format: 'der', type: 'spki' });
  return { key, agentPub: b64url(der.subarray(der.length - 32)) };
}

function encryptPayload(key, plaintext) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 });
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return { alg: 'x25519-chacha20poly1305-v1', nonce: b64url(nonce), ciphertext: b64url(ciphertext) };
}

function decryptPayload(key, payload) {
  const data = unb64url(payload.ciphertext);
  const decipher = createDecipheriv('chacha20-poly1305', key, unb64url(payload.nonce), { authTagLength: 16 });
  decipher.setAuthTag(data.subarray(data.length - 16));
  return Buffer.concat([decipher.update(data.subarray(0, data.length - 16)), decipher.final()]).toString('utf8');
}

function parseArgs(argv) {
  const args = {
    port: 32123,
    path: '/ws-mock',
    code: '123456',
    strictCode: false,
    chunkMs: 45,
    chunks: 14,
    quiet: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port') args.port = Number(argv[++i]);
    else if (a === '--path') args.path = argv[++i];
    else if (a === '--code') args.code = String(argv[++i]);
    else if (a === '--strict-code') args.strictCode = true;
    else if (a === '--chunk-ms') args.chunkMs = Number(argv[++i]);
    else if (a === '--chunks') args.chunks = Number(argv[++i]);
    else if (a === '--quiet') args.quiet = true;
  }
  return args;
}

export function startMockServer(overrides = {}) {
  const args = { ...parseArgs([]), ...overrides };
  const log = (...parts) => {
    if (!args.quiet) console.log(...parts);
  };

  const server = createServer((req, res) => {
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'websocket endpoint' }));
  });

  const wss = new WebSocketServer({ noServer: true });
  const issuedTokens = new Set();
  const failedOnce = new Set();
  const approvals = [];
  // session_id -> Set<{ ws, stream }>
  const sockets = new Map();

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== args.path) {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }
    const sessionId = url.searchParams.get('session_id') || 'default';
    wss.handleUpgrade(req, socket, head, (ws) => {
      const conn = {
        ws,
        sessionId,
        paired: false,
        clientId: null,
        e2eKey: null,
        pendingApproval: null,
        stream: null, // { timer, text, stop }
      };
      if (!sockets.has(sessionId)) sockets.set(sessionId, new Set());
      sockets.get(sessionId).add(conn);
      log(`[mock] connect session=${sessionId} (${sockets.get(sessionId).size} socket(s))`);

      ws.on('message', (data) => {
        let env;
        try {
          env = JSON.parse(String(data));
        } catch {
          return;
        }
        handleEnvelope(conn, env);
      });
      ws.on('close', () => {
        if (conn.stream) clearTimeout(conn.stream.timer);
        sockets.get(sessionId)?.delete(conn);
        log(`[mock] close session=${sessionId}`);
      });
    });
  });

  function send(conn, envelope) {
    if (conn.ws.readyState !== conn.ws.OPEN) return;
    conn.ws.send(JSON.stringify(envelope));
  }

  /** Send an event whose `content` (when present) is encrypted if the socket negotiated E2E. */
  function sendEvent(conn, type, payload, extra = {}) {
    let outbound = payload;
    if (conn.e2eKey && typeof payload.content === 'string') {
      const plain = JSON.stringify({ content: payload.content });
      const e2e = encryptPayload(conn.e2eKey, plain);
      const rest = { ...payload };
      delete rest.content;
      outbound = { e2e, ...rest };
      send(conn, { v: 1, type, session_id: conn.sessionId, agent_id: 'mock', payload: outbound, ...extra });
      return;
    }
    const envelope = { v: 1, type, session_id: conn.sessionId, agent_id: 'mock', payload: outbound, ...extra };
    if (typeof payload.content === 'string') envelope.content = payload.content;
    send(conn, envelope);
  }

  function sendError(conn, code, message, requestId) {
    send(conn, {
      v: 1,
      type: 'error',
      session_id: conn.sessionId,
      request_id: requestId,
      payload: { code, message },
    });
  }

  function handleEnvelope(conn, env) {
    if (!env || typeof env !== 'object' || env.v !== 1 || typeof env.type !== 'string') return;
    const payload = env.payload && typeof env.payload === 'object' ? env.payload : {};
    const requestId = typeof env.request_id === 'string' ? env.request_id : undefined;

    if (env.type === 'pairing_request') {
      // Mimics Momo's local loopback transport: the server pairs with its own
      // code and ignores payload.pairing_code unless --strict-code is set.
      if (args.strictCode && String(payload.pairing_code ?? '') !== args.code) {
        sendError(conn, 'pairing_invalid_code', 'pairing code is invalid', requestId);
        return;
      }
      let e2e = null;
      if (typeof payload.client_pub === 'string') {
        const derived = deriveServerE2eKey(payload.client_pub);
        if (!derived) {
          sendError(conn, 'pairing_invalid_client_pub', 'client_pub must be base64url X25519 public key', requestId);
          return;
        }
        conn.e2eKey = derived.key;
        e2e = { alg: 'x25519-chacha20poly1305-v1', agent_pub: derived.agentPub };
      }
      const token = `mock-jwt-${randomBytes(12).toString('base64url')}`;
      issuedTokens.add(token);
      conn.paired = true;
      conn.clientId = `client-${randomBytes(4).toString('hex')}`;
      send(conn, {
        v: 1,
        type: 'pairing_result',
        session_id: conn.sessionId,
        agent_id: 'mock',
        request_id: requestId,
        payload: {
          ok: true,
          client_id: conn.clientId,
          access_token: token,
          token_type: 'Bearer',
          expires_in: 3600,
          set_cookie: `nullclaw_ui_token=${token}; Path=/; HttpOnly; SameSite=Lax`,
          e2e_required: false,
          ...(e2e ? { e2e } : {}),
        },
      });
      log(`[mock] paired session=${conn.sessionId}${e2e ? ' e2e' : ''}`);
      return;
    }

    if (env.type === 'approval_response') {
      const pending = conn.pendingApproval;
      if (!pending) {
        log(`[mock] approval_response with nothing pending session=${conn.sessionId}`);
        return;
      }
      conn.pendingApproval = null;
      const approved = Boolean(payload.approved);
      approvals.push({ sessionId: conn.sessionId, approved });
      sendEvent(conn, 'tool_call', { id: 'call-approve', name: 'shell', arguments: { command: 'rm -rf build' } });
      sendEvent(
        conn,
        'tool_result',
        approved
          ? { id: 'call-approve', name: 'shell', ok: true, result: 'removed build/', duration_ms: 32 }
          : { id: 'call-approve', name: 'shell', ok: false, error: 'denied by the person', duration_ms: 1 },
      );
      log(`[mock] approval_response approved=${approved} session=${conn.sessionId}`);
      startStream(conn, `${pending.content} ${approved ? 'APPROVED' : 'DENIED'}`, pending.requestId);
      return;
    }

    if (env.type !== 'user_message') {
      // Real Momo silently drops every other inbound type (web.zig handleInboundEvent).
      return;
    }

    const token = payload.access_token ?? env.access_token;
    if (!token || !issuedTokens.has(token)) {
      sendError(conn, 'unauthorized', 'access_token is invalid or missing', requestId);
      return;
    }

    let content = payload.content ?? env.content;
    if (payload.e2e && conn.e2eKey) {
      try {
        const plain = decryptPayload(conn.e2eKey, payload.e2e);
        const parsed = JSON.parse(plain);
        content = typeof parsed.content === 'string' ? parsed.content : '';
      } catch {
        sendError(conn, 'e2e_decrypt_failed', 'failed to decrypt payload', requestId);
        return;
      }
    }
    if (typeof content !== 'string' || content.length === 0) {
      sendError(conn, 'invalid_payload', 'content is required', requestId);
      return;
    }

    if (content === '/stop' || content === '/abort') {
      const stream = conn.stream;
      if (stream) {
        clearTimeout(stream.timer);
        stream.stopped = true;
        conn.stream = null;
        sendFinal(conn, stream.text, true);
        log(`[mock] /stop cancelled session=${conn.sessionId} after ${stream.sentChunks} chunk(s)`);
      } else {
        log(`[mock] /stop with nothing streaming session=${conn.sessionId}`);
      }
      return;
    }

    if (content.startsWith('/fail')) {
      const key = `${conn.sessionId}:${content}`;
      if (!failedOnce.has(key)) {
        failedOnce.add(key);
        sendError(conn, 'mock_failure', 'mock refusal for testing retry', requestId);
        return;
      }
    }

    if (content.startsWith('/approve')) {
      conn.pendingApproval = { content, requestId };
      sendEvent(conn, 'tool_call', { id: 'call-approve', name: 'shell', arguments: { command: 'rm -rf build' } });
      sendEvent(conn, 'approval_request', {
        id: 'approval-1',
        action: 'shell: rm -rf build',
        reason: 'cleaning the build directory before a rebuild',
      });
      log(`[mock] approval_request session=${conn.sessionId}`);
      return;
    }

    if (content.startsWith('/tools')) {
      // Scripted activity: thinking, two tool calls (one is an edit with a diff), then
      // an answer with token figures. Only emitted for this trigger — the real harness
      // decides when to send these events.
      sendEvent(conn, 'assistant_thinking', { content: 'The build is failing on the port constant. ' });
      sendEvent(conn, 'assistant_thinking', { content: 'Check the test output, then patch it.' });
      sendEvent(conn, 'tool_call', { id: 'call-1', name: 'shell', arguments: { command: 'zig build test' } });
      sendEvent(conn, 'tool_result', {
        id: 'call-1',
        name: 'shell',
        ok: true,
        result: '3 tests passed, 1 failed: server binds the wrong port',
        duration_ms: 1840,
      });
      sendEvent(conn, 'tool_call', {
        id: 'call-2',
        name: 'edit',
        arguments: {
          path: 'src/server.ts',
          old_string: 'export const port = 3000;\nexport const host = "127.0.0.1";',
          new_string: 'export const port = 32123;\nexport const host = "127.0.0.1";',
        },
      });
      sendEvent(conn, 'tool_result', {
        id: 'call-2',
        name: 'edit',
        ok: true,
        result: 'updated src/server.ts (+1 −1)',
        duration_ms: 24,
      });
      startStream(conn, content, requestId, {
        usage: { prompt_tokens: 1240, completion_tokens: 168, total_tokens: 1408, cost_usd: 0.00042 },
      });
      return;
    }

    // `/slow` streams 20 chunks at 180 ms so the UI Stop button has time to act.
    const slow = content.startsWith('/slow');
    startStream(conn, content, requestId, slow ? { chunkMs: 180, chunks: 20 } : undefined);
  }

  function sendFinal(conn, text, partial, usage) {
    sendEvent(conn, 'assistant_final', { content: text, ...(usage ? { usage } : {}) }, partial ? { mock_partial: true } : {});
  }

  function buildAnswer(content) {
    const echo = content.length > 160 ? `${content.slice(0, 160)}…` : content;
    const code = [
      '```ts',
      'export function greet(name: string): string {',
      '  return `Hello, ${name}`;',
      '}',
      '```',
    ].join('\n');
    return [
      `**Mock answer** for: ${echo}`,
      '',
      'Chunks on the wire are *deltas*: the client appends each `assistant_chunk` and replaces the text with `assistant_final`.',
      '',
      code,
      '',
      '- one bullet',
      '- a second bullet with `inline code`',
      '',
      '| field | meaning |',
      '| --- | --- |',
      '| `content` | delta text |',
      '| `request_id` | echo of the send |',
      '',
      'Done.',
    ].join('\n');
  }

  function startStream(conn, content, requestId, timing) {
    if (conn.stream) {
      clearTimeout(conn.stream.timer);
      conn.stream = null;
    }
    const chunkMs = timing?.chunkMs ?? args.chunkMs;
    const targetChunks = timing?.chunks ?? args.chunks;
    const full = buildAnswer(content);
    // Split into word-ish deltas so streaming is visible and multi-chunk.
    const pieces = [];
    const words = full.split(/(\s+)/);
    const perPiece = Math.max(1, Math.ceil(words.length / targetChunks));
    for (let i = 0; i < words.length; i += perPiece) {
      pieces.push(words.slice(i, i + perPiece).join(''));
    }
    const stream = { text: '', pieces, index: 0, sentChunks: 0, timer: null, stopped: false };
    conn.stream = stream;
    log(`[mock] stream session=${conn.sessionId} request=${requestId ?? '-'} pieces=${pieces.length}`);

    const tick = () => {
      if (conn.stream !== stream || stream.stopped) return;
      if (stream.index >= stream.pieces.length) {
        conn.stream = null;
        sendFinal(conn, stream.text, false, timing?.usage);
        log(`[mock] final session=${conn.sessionId} chunks=${stream.sentChunks} chars=${stream.text.length}`);
        return;
      }
      const delta = stream.pieces[stream.index++];
      stream.text += delta;
      stream.sentChunks += 1;
      sendEvent(conn, 'assistant_chunk', { content: delta });
      stream.timer = setTimeout(tick, chunkMs);
    };
    stream.timer = setTimeout(tick, chunkMs);
  }

  return new Promise((resolve) => {
    server.listen(args.port, '127.0.0.1', () => {
      const address = server.address();
      const actualPort = typeof address === 'object' && address ? address.port : args.port;
      log(`[mock] WebChannel v1 mock listening on ws://127.0.0.1:${actualPort}${args.path} (pairing_code=${args.strictCode ? args.code : 'ignored, local mode'})`);
      resolve({
        server,
        wss,
        args,
        port: actualPort,
        url: `ws://127.0.0.1:${actualPort}${args.path}`,
        close: () =>
          new Promise((done) => {
            for (const set of sockets.values()) {
              for (const conn of set) {
                if (conn.stream) clearTimeout(conn.stream.timer);
                conn.ws.terminate();
              }
            }
            wss.close();
            server.close(() => done());
          }),
        stats: () => ({ sessions: [...sockets.keys()], tokens: issuedTokens.size, approvals: [...approvals] }),
      });
    });
  });
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  startMockServer(args).then((s) => {
    console.log(`[mock] ready at ${s.url}`);
  });
  process.on('SIGINT', () => process.exit(0));
  process.on('SIGTERM', () => process.exit(0));
}
