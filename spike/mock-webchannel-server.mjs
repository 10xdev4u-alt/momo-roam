#!/usr/bin/env node
// Mock WebChannel v1 server for the Momo Roam Phase 0 spike and the UI smoke test.
//
// Speaks the subset of `spec/webchannel_v1.json` that Momo's `src/channels/web.zig`
// actually implements today: pairing_request -> pairing_result, user_message ->
// assistant_chunk* + assistant_final, error. One socket = one bound session_id.
//
// Usage:
//   node spike/mock-webchannel-server.mjs [--port 32123] [--path /ws-mock]
//        [--code 123456] [--strict-code] [--chunk-ms 45] [--chunks 14] [--quiet]
//   Like Momo's local loopback transport, pairing_request succeeds without
//   checking the pairing_code (web.zig handleRelayPairingRequest) unless
//   --strict-code is passed.
//
//   Message triggers (for the UI smoke test):
//     /fail…  refuse the first send, answer the retry
//     /slow…  stream 20 chunks at 180 ms each so Stop has time to act
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { WebSocketServer } from 'ws';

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
        },
      });
      log(`[mock] paired session=${conn.sessionId}`);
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
    const content = payload.content ?? env.content;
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

    // `/slow` streams 20 chunks at 180 ms so the UI Stop button has time to act.
    const slow = content.startsWith('/slow');
    startStream(conn, content, requestId, slow ? { chunkMs: 180, chunks: 20 } : undefined);
  }

  function sendFinal(conn, text, partial) {
    send(conn, {
      v: 1,
      type: 'assistant_final',
      session_id: conn.sessionId,
      agent_id: 'mock',
      payload: { content: text },
      content: text,
      ...(partial ? { mock_partial: true } : {}),
    });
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
        sendFinal(conn, stream.text, false);
        log(`[mock] final session=${conn.sessionId} chunks=${stream.sentChunks} chars=${stream.text.length}`);
        return;
      }
      const delta = stream.pieces[stream.index++];
      stream.text += delta;
      stream.sentChunks += 1;
      send(conn, {
        v: 1,
        type: 'assistant_chunk',
        session_id: conn.sessionId,
        agent_id: 'mock',
        payload: { content: delta },
        content: delta,
      });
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
        stats: () => ({ sessions: [...sockets.keys()], tokens: issuedTokens.size }),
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
