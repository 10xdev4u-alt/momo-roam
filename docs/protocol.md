# Momo WebChannel v1 — protocol notes (Phase 0 spike)

Date: 2026-12-31. Sources: `spec/webchannel_v1.json` and `src/channels/web.zig` in the Momo checkout
(`10xdev4u-alt/momo`, read-only — nothing there was modified), plus two probe runs:

- **mock**: `spike/mock-webchannel-server.mjs` (speaks the subset of v1 Momo implements) → `SPIKE PASS`
- **live**: `nullclaw 2026.5.29` gateway on `ws://127.0.0.1:32123/ws-<secret>`, `channels.web` from
  `~/.nullclaw/config.json` (`message_auth_mode: "pairing"`, loopback) → `SPIKE PASS`

Reproduce:

```sh
# terminal 1 — mimics Momo's local loopback pairing (code ignored; add --strict-code to enforce it)
node spike/mock-webchannel-server.mjs --port 32199 --path /ws-mock
# terminal 2
node spike/probe.mjs --url ws://127.0.0.1:32199/ws-mock

# against a real Momo web channel (loopback; the pairing code is ignored locally)
node spike/probe.mjs --url ws://127.0.0.1:32123/ws-<secret>

# real answer in the actual UI (headless Chromium) against the real channel
node scripts/live-check.mjs --url ws://127.0.0.1:32123/ws-<secret> --prompt "Reply with a haiku about sockets."
```

Live UI check on 2026-12-31 against `nullclaw 2026.5.29` on the device: paired in 1144 ms, the answer
arrived in 6.0 s (`status=done`, 76 chars: "Two ports open wide, / a handshake across the wire — / words
flow both ways now."). Screenshot: `docs/screenshots/live-desktop.png`.

## Envelope

```json
{ "v": 1, "type": "<event>", "session_id": "<id>", "agent_id": "?", "request_id": "?",
  "payload": { }, "access_token": "?", "auth_token": "?" }
```

`v`, `type`, `session_id` are required; the socket's bound `session_id` wins over the field
(`web.zig:1426-1438`). `request_id` is echoed where the server supports it: in `pairing_result`
and in `error`, not on `assistant_chunk`/`assistant_final`.

### Events Momo actually speaks (local transport)

| Event | Direction | Wire shape observed |
|---|---|---|
| `pairing_request` | UI → core | `payload.pairing_code` |
| `pairing_result` | core → UI | `payload: { ok, client_id, access_token, token_type: "Bearer", expires_in, set_cookie, e2e_required }` |
| `user_message` | UI → core | `payload: { content, access_token }` (`sender_id` optional) |
| `assistant_chunk` | core → UI | `payload.content` **delta**; the server also repeats it at top-level `content` (`web.zig:1354-1360`) |
| `assistant_final` | core → UI | `payload.content` = whole final text (also top-level `content`) |
| `error` | both | `payload: { code, message }`, `request_id` echoed |

`tool_call`, `tool_result`, `approval_request`, `approval_response` are in the spec but never emitted
or handled by `web.zig` (`handleInboundEvent` only branches on `pairing_request` and `user_message`,
`web.zig:1440-1449`).

## Findings

### 1. Pairing on loopback ignores the pairing code

`handleRelayPairingRequest` calls `guard.attemptPair(guard.pairingCode())` when the transport is
local (`web.zig:901-905`), i.e. it pairs the socket with its own generated code regardless of
`payload.pairing_code`. After a successful pair the guard rotates the code (`web.zig:908`), so every
new socket can pair again without knowing the code.

Observed live:

```
[probe-a] paired client=ui-e9fb275db6877ad7 token_type=Bearer expires_in=86400
[probe-b] paired
```

The token is a JWT for `client_id` and is not bound to a session: one token can be reused on
another session's socket, and `user_message` on a new session binds that session to the client
(`web.zig` `upsertSessionBinding`). Relay (non-loopback) mode is the one that consumes the one-time
code (`attemptPair(pairing_code)` at `web.zig:905`).

**What Momo Roam does:** the pair screen takes the endpoint (`ws://host:port/<secret-path>`) and an
optional pairing code. The JWT stays in memory only; the endpoint is kept in `localStorage`, so a
reload re-pairs automatically on loopback and the user only types the code again in relay mode.

### 2. `assistant_chunk` is a delta

`streaming.zig:36-40` maps provider deltas to `Event{stage: .chunk, text: delta}` and `web.zig:1319`
emits them as `assistant_chunk`; the final stage is the full text (`web.zig:1365-1378`).

Mock probe:

```
[probe-a] chunks=14 sum=432 final=432 delta==final: true
```

Live probe:

```
[probe-a] chunks=3  sum=109 final=109 delta==final: true
```

**What Momo Roam does:** append each chunk to the open answer row; on `assistant_final` replace the
row's text with the final text and clear `streaming`.

### 3. A final can arrive with zero chunks

The live gateway answered two follow-up questions with an `assistant_final` only (50 and 83 chars,
no `assistant_chunk`). A client that only creates an answer row on the first chunk loses the answer.

**What Momo Roam does:** `finalize` creates the answer row if none is open, and keeps the streamed
text if a final ever arrives empty.

### 4. One socket = one session

`?session_id=` at upgrade sets the bound id (default `"default"`, `web.zig:1729`); outbound events
are broadcast only to sockets bound to that session; inbound messages become
`web:<account>:direct:<session_id>` (`web.zig:1567-1568`). The channel caps connections at 64.

**What Momo Roam does:** one WebSocket per session id, opened lazily when a session is first used
and kept while it is active. Two sessions streaming at once is two sockets:

```
[concurrency] interleaved: A chunks=14 B chunks=14 B-events-during-A=14   (mock)
```

On the live gateway the two replies were both in flight from the client's side and landed 7.5 s
apart (the model backend is the bottleneck, not the channel).

### 5. `/stop` cancels through the chat command

The channel has no cancel event; `/stop` and `/abort` are control-plane commands
(`control_plane.zig:137`, `isStopLikeCommand`) sent as ordinary `user_message` text.

Mock probe:

```
[stop] sent /stop after 164 ms
[stop] chunks before stop=3, after=0, late=0, final=true (126 chars)
```

The mock aborts the stream and sends `assistant_final` with the partial text. On the live gateway
`/stop` sent 722 ms into a long answer produced no further chunks and no final within the 3 s grace
window — the run was aborted.

**What Momo Roam does:** the Stop button sends `/stop` as a `user_message` on that session's socket
and marks the open answer as stopped: it settles on `assistant_final` if one arrives, otherwise the
UI marks it cancelled after a 1.5 s grace.

### 6. Error events

`error { code, message, request_id? }` — codes seen in `web.zig`: `unauthorized` (missing/invalid
token), `invalid_payload` (`content` required), `pairing_invalid_code`, `pairing_code_expired`.
Request-scoped errors echo `request_id`; when one matches an optimistically added user row, the UI
marks that row failed and offers Retry.

## What the protocol does not give the UI

- No wire session list, history replay or rename — Phase 2 reads the session store through the
  CLI-backed shim (below); live-only sessions stay local and ephemeral.
- No wire model/agent lists — the model list comes from `momo models summary --json` via the shim;
  agents are not exposed anywhere and model switching stays a slash command.
- No tool calls, approvals, or idle/streaming status — the UI infers streaming from chunks and the
  pending/final exchange.

## Phase 2 — history, sessions and model list via a CLI-backed shim

Decision: **(a) a UI-side shim**, not compile-time-gated wire events.

What the harness exposes today (checked on the Altare sandbox against the running gateway,
`git -C momo status` clean at `e79bb08c`):

| Need | What exists today |
|---|---|
| Session list | `momo history list [--limit N] [--offset N] --json` → `{ total, limit, offset, sessions: [{ session_id, message_count, first_message_at, last_message_at }] }` |
| History replay | `momo history show <session_id> [--limit N] [--offset N] --json` → `{ session_id, total, limit, offset, messages: [{ role, content, created_at }] }` |
| Model / provider list | `momo models summary --json` → `{ default_provider, default_model, providers: [{ name, has_key }] }` (no credential values) |
| Cancel | already shipped in Phase 1 through the `/stop` chat command |
| Agents list | not exposed by any CLI command — left out |
| Wire events | none of the above exist on `web.zig` (`handleInboundEvent` only branches on `pairing_request` and `user_message`) |

Both `history` commands read the same memory session store the gateway writes to (`src/main.zig:3319-3555`,
`buildHistoryMemoryConfig(cfg.memory)`), so the shim sees live turns as soon as a turn is persisted. The
history session key is `agent:<agent>:web:direct:<session_id>` (`web.zig:1567`, `agent_routing.zig:183-189`),
so the UI derives its `?session_id=` value by stripping the prefix and a replayed session can be continued
on the same wire session — verified live (below).

Why not the gated WS events: they would require a new `src/channels/web_ui_events.zig` branch, a rebuild of
the harness with `-Dweb_ui_events`, and a restart of the running gateway before the UI could show history
at all. The shim needs no Zig change (default binary and test count untouched) and works against the
already-running Momo today. The model route and its `momo models summary` output are read-only and expose
`has_key` booleans only.

### Shim

`server/shim.mjs` (Node ≥ 20, no dependencies):

```sh
node server/shim.mjs --port 32124 --momo momo          # binds 127.0.0.1 by default
```

| Route | Backing command |
|---|---|
| `GET /health` | `momo --version` (cached) |
| `GET /sessions?limit=50&offset=0` | `momo history list … --json`, each entry gains `ui_session_id` |
| `GET /history?session_id=…&limit=100&offset=0` | `momo history show <id> … --json` |
| `GET /models` | `momo models summary --json` |

It runs `momo` with `execFile` (argv array, no shell), validates `session_id` against
`[A-Za-z0-9_.:@-]{1,160}` (rejecting `-` prefixes), clamps `limit`/`offset`, strips the
`info(memory): …` log lines Momo prints before its JSON, binds loopback by default, and sets
`Access-Control-Allow-Origin` (`*`, or `--origin`). Nothing in the responses is a secret.

### UI

- Pair screen and Settings take an optional shim URL (`http://127.0.0.1:32124`).
- Rail: an **On Momo** section lists saved sessions not yet opened here (id, message count, last-seen
  time). Opening one loads its history into the transcript and reuses the derived `ui_session_id`, so
  the same socket key continues the conversation.
- Transcript: replayed `user`/`assistant` messages become ordinary user/answer rows (text-only, as
  persisted); the session title is derived from the first user message. Loading and failure states have
  a Retry.
- Title bar: a read-only model chip from `models.summary` (`solar-mini-4-5:free` on the sandbox);
  Settings lists the provider and its `key set`/`no key` state.
- Persistence: history-origin sessions cache their replayed rows and the shim URL in `localStorage`;
  live-only sessions stay ephemeral as in Phase 1.

### Live verification (2026-12-31, Altare sandbox)

Shim run on the device with `--momo` wrapping `ssh momo-altare momo` (the sandbox has no Node; the
`momo` CLI reads the live store):

```
GET http://127.0.0.1:32125/sessions
{"total":1,...,"sessions":[{"session_id":"agent:main:web:direct:s-2f32b3ed","ui_session_id":"s-2f32b3ed","message_count":2,...}]}
GET /models
{"default_provider":"custom:http://127.0.0.1:8686/v1","default_model":"custom:http://127.0.0.1:8686/v1/upstage/solar-mini-4-5:free",...}
```

`node scripts/live-check.mjs --url wss://momo.iac.indevs.in/ws-b389340801efade9 --shim http://127.0.0.1:32125`:

```
paired in 1789 ms
model chip: solar-mini-4-5:free
shim listed 1 saved session(s); opening "s-2f32b3ed / 2 msgs · 5h"
replayed 1 user / 1 answer rows, title "One sentence: what model are you running on?"
answer (12215 ms, status=done, 68 chars): Yes, I can see our earlier messages and I'm continuing this session.
LIVE PASS
```

Afterwards `GET /history` for that session returned 4 messages — the replayed session continued on the
same harness session (`docs/screenshots/live-desktop-history.png`).

## Phase 3 — events the polish layer reads, and what Momo actually sends

Date: 2027-01-01. Checked against `10xdev4u-alt/momo` `main` (`63523fa`, all five harness phases merged)
and the Altare sandbox running the Phase 5 release binary.

### What the harness emits today

| Event | Direction | `web.zig` | Notes |
|---|---|---|---|
| `pairing_request` / `pairing_result` | both | yes | `payload.client_pub` accepted; the reply adds `e2e: { alg, agent_pub }` when a key was derived |
| `user_message` | UI → core | yes | plain `content`, or `payload.e2e` (ChaCha20-Poly1305) when pairing carried `client_pub` |
| `assistant_chunk` / `assistant_final` | core → UI | yes | `payload.e2e` instead of `content` when the session is encrypted |
| `error` | both | yes | |
| `tool_call`, `tool_result`, `approval_request`, `approval_response` | both | **no** | in `spec/webchannel_v1.json`, never written or handled by `web.zig` |
| `assistant_thinking`, `thinking`, `usage` | core → UI | **no** | additive events this UI understands; not implemented in the harness |

`-Dweb_ui_events=true` (Phase 5) adds three HTTP GET routes on the gateway — `/api/v1/sessions`,
`/api/v1/models`, `/api/v1/agents` — not wire events. The published `latest` release asset is the
flags-off build: on the sandbox `momo team` prints `Unknown command: team` and
`GET http://127.0.0.1:3000/api/v1/sessions` returns 404. `momo history show --json` still reads only the
text `messages` table, so replay stays text-only.

### What the UI does with those events

- `tool_call { name, arguments, id? }` → a tool card (one-line summary; expand for arguments/result).
  `tool_result { ok, result?, error?, duration_ms?, id? }` pairs by `id`, else by name against the latest
  running call. A `write`/`edit` call carrying `old_string`/`new_string` (or a result containing a unified
  diff) renders the diff view. Calls still running when `assistant_final` lands are marked failed.
- `assistant_thinking { content }` (or `thinking`) → collapsed "Thought" row; closes when the answer or a
  tool call starts or the final arrives.
- `approval_request { action, reason?, id? }` → card with Approve/Deny; the UI replies
  `approval_response { approved, reason?, access_token }` on the same socket.
- `usage { prompt_tokens, completion_tokens, total_tokens?, cost_usd? }` (on `assistant_final` or as its own
  event) → per-answer line and a session total chip.
- Unknown event types are ignored; a connection that never sends these events renders exactly the Phase 2
  transcript. No placeholder or invented values are shown.

### E2E, as `web.zig` expects it

- Pair with `payload.client_pub` = base64url raw X25519 public key (32 bytes).
- `pairing_result.payload.e2e = { alg: "x25519-chacha20poly1305-v1", agent_pub }`.
- `shared = X25519(client_secret, agent_pub)`, `key = SHA-256("webchannel-e2e-v1" || shared)`.
- Payload: `{ algs, nonce, ciphertext }`, nonce 12 bytes, ChaCha20-Poly1305 (16-byte tag appended),
  both base64url; plaintext is the JSON `{"content": "..."}`.
- If the server returns no `e2e.agent_pub`, Settings says the connection stays plaintext.

Verified live against the sandbox gateway (`node scripts/live-check.mjs --url wss://<host>/<ws-path> --e2e`):
paired, `E2E negotiated with the server (e2e chip shown)`, answer arrived decrypted (`status=done`, no
console errors). The model backend itself replied `An error occurred. Try again.` during that run — the
transport and crypto worked end to end.

### Mock triggers (smoke test)

`spike/mock-webchannel-server.mjs` emits the Phase 3 events on demand so the smoke can verify the UI:

- `/tools…` → two thinking deltas, a `shell` call/result, an `edit` call with a diff and result, an
  answer whose `assistant_final` carries `usage`.
- `/approve…` → `approval_request`; the stream resumes once `approval_response` arrives (recorded in
  `stats().approvals`).
- `payload.client_pub` at pair time negotiates the same X25519/ChaCha20-Poly1305 as `web.zig`.

### Verification recorded for Phase 3 (2027-01-01)

- `npx vitest run`: 8 files, 71 tests passed (reducers incl. tool/thinking/approval/usage, diff parser,
  shortcuts, attachments, E2E interop against Node's OpenSSL X25519 + ChaCha20-Poly1305).
- `npm run build` + `node scripts/smoke.mjs`: 18/18 steps passed — including tool cards, diff, thinking,
  usage, approval_response, attachments, shortcut rebinding, manifest + active service worker, encrypted
  streaming, screenshots and the offline shell; 0 console errors.
- `node scripts/lighthouse.mjs`: Lighthouse 11 PWA category **1**, `installable-manifest` PASS,
  `viewport` PASS.
- Live: plain and `--e2e` checks against the sandbox gateway both `LIVE PASS`.
