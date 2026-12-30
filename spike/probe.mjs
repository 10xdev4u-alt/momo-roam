#!/usr/bin/env node
// Phase 0 protocol probe for Momo's WebChannel v1.
//
//   node spike/probe.mjs --url ws://127.0.0.1:32123/ws-mock --code 123456
//   node spike/probe.mjs --url wss://momo-ws.example/ws-<secret> --local   (Momo local loopback)
//
// What it does, against either the mock server or a real Momo web channel:
//   1. pairs socket A (session probe-a) and prints the pairing result summary
//   2. sends one message on A, prints every assistant_chunk delta and the final,
//      and checks that concatenating the deltas equals the final text
//   3. opens socket B (session probe-b) CONCURRENTLY and streams a second answer
//   4. sends a long prompt on A, waits for the first chunk, sends `/stop`, and
//      reports whether the stream stopped
import WebSocket from 'ws';

function parseArgs(argv) {
  const args = {
    url: process.env.MOMO_WS_URL || 'ws://127.0.0.1:32123/ws-mock',
    code: process.env.MOMO_PAIRING_CODE || '',
    message: 'Reply with one short sentence about what you are.',
    longMessage:
      'Write a long, detailed answer (about 400 words) explaining how streaming text deltas work on a WebSocket. Do not use tools.',
    timeout: 60000,
    stopWait: 2500,
    json: false,
    noStop: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url') args.url = argv[++i];
    else if (a === '--code') args.code = argv[++i];
    else if (a === '--message') args.message = argv[++i];
    else if (a === '--long-message') args.longMessage = argv[++i];
    else if (a === '--timeout') args.timeout = Number(argv[++i]);
    else if (a === '--stop-wait') args.stopWait = Number(argv[++i]);
    else if (a === '--json') args.json = true;
    else if (a === '--no-stop') args.noStop = true;
  }
  return args;
}

const stamp = () => new Date().toISOString().slice(11, 23);
const log = (...p) => console.log(`[${stamp()}]`, ...p);

function contentOf(env) {
  const payload = env && typeof env.payload === 'object' && env.payload ? env.payload : {};
  if (typeof payload.content === 'string') return payload.content;
  if (typeof env.content === 'string') return env.content;
  return '';
}

function openSocket(baseUrl, sessionId) {
  const u = new URL(baseUrl);
  u.searchParams.set('session_id', sessionId);
  return new WebSocket(u.toString());
}

class ProbeSocket {
  constructor(url, sessionId, name) {
    this.url = url;
    this.sessionId = sessionId;
    this.name = name;
    this.events = [];
    this.chunks = [];
    this.final = null;
    this.errors = [];
    this.paired = null;
    this.waiters = [];
    this.ws = openSocket(url, sessionId);
    this.opened = new Promise((resolve, reject) => {
      this.ws.on('open', resolve);
      this.ws.on('error', reject);
    });
    this.ws.on('message', (data) => this.onMessage(data));
    this.ws.on('close', (code) => log(`[${name}] socket closed (${code})`));
  }

  onMessage(data) {
    let env;
    try {
      env = JSON.parse(String(data));
    } catch {
      return;
    }
    this.events.push({ env, at: Date.now() });
    if (env.type === 'pairing_result') {
      this.paired = env;
    } else if (env.type === 'assistant_chunk') {
      const delta = contentOf(env);
      this.chunks.push(delta);
      log(`[${this.name}] assistant_chunk delta(${delta.length})=${JSON.stringify(delta)}`);
    } else if (env.type === 'assistant_final') {
      const text = contentOf(env);
      this.final = { text, at: Date.now(), raw: env };
      log(`[${this.name}] assistant_final (${text.length} chars)`);
    } else if (env.type === 'error') {
      this.errors.push(env.payload || {});
      log(`[${this.name}] error ${env.payload?.code}: ${env.payload?.message}`);
    }
    const pending = this.waiters.slice();
    this.waiters.length = 0;
    for (const w of pending) w();
  }

  /** Resolves when `predicate()` is true or rejects after `ms`. */
  waitUntil(predicate, ms, what) {
    if (predicate()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`timeout waiting for ${what} (${ms}ms)`));
      }, ms);
      const check = () => {
        if (predicate()) {
          clearTimeout(timer);
          resolve();
        } else {
          this.waiters.push(check);
        }
      };
      this.waiters.push(check);
    });
  }

  async pair(code) {
    await this.opened;
    this.ws.send(
      JSON.stringify({
        v: 1,
        type: 'pairing_request',
        session_id: this.sessionId,
        request_id: `pair-${this.name}-${Date.now()}`,
        payload: { pairing_code: code },
      }),
    );
    await this.waitUntil(() => this.paired || this.errors.length > 0, 10000, 'pairing_result');
    if (this.errors.length > 0) throw new Error(`pairing failed: ${this.errors[0].code}: ${this.errors[0].message}`);
    return this.paired;
  }

  get token() {
    return this.paired?.payload?.access_token;
  }

  sendMessage(content, requestId) {
    const envelope = {
      v: 1,
      type: 'user_message',
      session_id: this.sessionId,
      request_id: requestId,
      payload: { content, access_token: this.token },
    };
    this.ws.send(JSON.stringify(envelope));
    return requestId;
  }

  resetStream() {
    this.chunks = [];
    this.final = null;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* already closed */
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const results = { url: args.url, sessionA: {}, sessionB: {}, concurrency: {}, stop: {} };
  let ok = true;
  const report = (line) => {
    if (!args.json) console.log(line);
  };

  log(`probe against ${args.url}`);

  // ── 1. Pair + single message on session probe-a ──────────────────────────
  const a = new ProbeSocket(args.url, 'probe-a', 'probe-a');
  const pairA = await a.pair(args.code);
  log(`[probe-a] paired client=${pairA.payload.client_id} token_type=${pairA.payload.token_type} expires_in=${pairA.payload.expires_in}`);
  results.pair = {
    ok: Boolean(pairA.payload.ok),
    token_type: pairA.payload.token_type,
    expires_in: pairA.payload.expires_in,
    e2e_required: pairA.payload.e2e_required,
  };

  const t0 = Date.now();
  a.sendMessage(args.message, 'req-1');
  await a.waitUntil(() => a.final || a.errors.length > 0, args.timeout, 'first assistant_final');
  const streamMs = Date.now() - t0;
  if (a.errors.length > 0) {
    log(`[probe-a] server error: ${a.errors[0].code}: ${a.errors[0].message}`);
    ok = false;
  }
  const joined = a.chunks.join('');
  const finalText = a.final?.text ?? '';
  const deltaMatchesFinal = a.chunks.length > 0 && joined === finalText;
  results.sessionA = {
    chunks: a.chunks.length,
    chunkChars: joined.length,
    finalChars: finalText.length,
    deltaMatchesFinal,
    streamMs,
    finalPreview: finalText.slice(0, 120),
  };
  log(`[probe-a] chunks=${a.chunks.length} sum=${joined.length} final=${finalText.length} delta==final: ${deltaMatchesFinal}`);
  log(`[probe-a] final preview: ${JSON.stringify(finalText.slice(0, 120))}`);
  if (!deltaMatchesFinal) {
    ok = false;
    log('[probe-a] MISMATCH between concatenated chunks and assistant_final');
  }

  // ── 2. Second session concurrently ───────────────────────────────────────
  const b = new ProbeSocket(args.url, 'probe-b', 'probe-b');
  await b.pair(args.code);
  log('[probe-b] paired');
  const bStart = Date.now();
  b.sendMessage('Say HELLO from session B in one line.', 'req-b-1');
  await b.waitUntil(() => b.final || b.errors.length > 0, args.timeout, 'session B final');
  const bJoined = b.chunks.join('');
  results.sessionB = {
    chunks: b.chunks.length,
    finalChars: b.final?.text.length ?? 0,
    deltaMatchesFinal: b.chunks.length > 0 && bJoined === (b.final?.text ?? ''),
    streamMs: Date.now() - bStart,
  };
  if (b.errors.length > 0 || !results.sessionB.deltaMatchesFinal) ok = false;

  // Both sessions streamed at the same time if B's events happened inside A's
  // stream window (or vice versa).
  const aWindow = [a.events[0]?.at ?? 0, a.final?.at ?? 0];
  const bChunksDuringA = b.events.filter((e) => e.env.type === 'assistant_chunk' && e.at >= aWindow[0] && e.at <= aWindow[1]).length;
  results.concurrency = { aChunksDuringB: bChunksDuringA, parallel: bChunksDuringA > 0 };
  log(`[concurrency] B chunk events that landed while A was streaming: ${bChunksDuringA}`);

  // Explicit interleaved concurrency test: A and B both streaming right now.
  a.resetStream();
  a.sendMessage('Count slowly from 1 to 20, one number per line.', 'req-a-2');
  b.resetStream();
  b.sendMessage('Count slowly from 100 to 120, one number per line.', 'req-b-2');
  const interleaveStart = Date.now();
  await Promise.allSettled([
    a.waitUntil(() => a.final || a.errors.length > 0, args.timeout, 'interleaved A final'),
    b.waitUntil(() => b.final || b.errors.length > 0, args.timeout, 'interleaved B final'),
  ]);
  const aFinalAt = a.final?.at ?? 0;
  const bDuringAEvents = b.events.filter(
    (e) => (e.env.type === 'assistant_chunk' || e.env.type === 'assistant_final') && e.at >= interleaveStart && e.at <= Math.max(aFinalAt, interleaveStart + 1),
  ).length;
  results.concurrency.interleaved = {
    aChunks: a.chunks.length,
    bChunks: b.chunks.length,
    bEventsDuringA: bDuringAEvents,
    aFinalAt,
    bFinalAt: b.final?.at ?? 0,
    parallel: Boolean(a.final && b.final && bDuringAEvents > 0),
  };
  log(`[concurrency] interleaved: A chunks=${a.chunks.length} B chunks=${b.chunks.length} B-events-during-A=${bDuringAEvents}, A final at ${aFinalAt || '-'}, B final at ${b.final?.at ?? '-'}`);

  // ── 3. /stop ─────────────────────────────────────────────────────────────
  if (!args.noStop) {
    a.resetStream();
    a.sendMessage(args.longMessage, 'req-stop');
    const sentAt = Date.now();
    try {
      // Wait for the first chunk, but never longer than 600 ms: an answer may
      // arrive with no streamed chunk at all (observed on the live gateway).
      await a.waitUntil(() => a.chunks.length > 0 || a.final || a.errors.length > 0, 600, 'first chunk of long answer');
    } catch {
      /* no chunk inside the window; still send /stop */
    }
    if (!a.final) await new Promise((r) => setTimeout(r, 120));
    const stopSentAt = Date.now();
    a.sendMessage('/stop', 'req-stop-cmd');
    log('[stop] sent /stop after', stopSentAt - sentAt, 'ms');
    try {
      await a.waitUntil(() => a.final || a.errors.length > 0, args.stopWait, 'final after /stop');
    } catch {
      /* no final within the grace window */
    }
    // Give the server a moment, then watch for any chunk arriving after /stop.
    await new Promise((r) => setTimeout(r, 400));
    const chunksAtStop = a.chunks.length;
    await new Promise((r) => setTimeout(r, 600));
    const chunksAfter = a.chunks.length - chunksAtStop;
    const chunksAfterStopSent = a.events.filter((e) => e.env.type === 'assistant_chunk' && e.at > stopSentAt + 250).length;
    results.stop = {
      stopSentAt,
      chunksBeforeStop: chunksAtStop,
      chunksAfterStop: chunksAfter,
      chunksAfterStopSent,
      finalAfterStop: Boolean(a.final),
      finalChars: a.final?.text.length ?? 0,
      stopped: a.final !== null || chunksAfterStopSent === 0,
    };
    log(`[stop] chunks before stop=${chunksAtStop}, after=${chunksAfter}, late=${chunksAfterStopSent}, final=${Boolean(a.final)} (${a.final?.text.length ?? 0} chars)`);
  }

  a.close();
  b.close();

  results.ok = ok;
  if (args.json) console.log(JSON.stringify(results, null, 2));
  else {
    report('');
    report(ok ? 'SPIKE PASS' : 'SPIKE FAIL');
  }
  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  console.error('probe error:', err.message);
  process.exit(1);
});
