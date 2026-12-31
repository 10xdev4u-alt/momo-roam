# Momo Roam

A Roam-like web UI for **Momo** (the NullClaw agent harness): pair with a Momo web channel, keep several
sessions side by side, and read streamed answers in a quiet, Pi-style transcript.

This repository holds **Phase 0** (protocol spike, `spike/`, findings in [`docs/protocol.md`](docs/protocol.md)),
**Phase 1** (the chat MVP in `src/`), **Phase 2** (saved sessions, transcript replay and the model list
through the CLI-backed history shim in `server/shim.mjs`) and **Phase 3** (tool/thinking/approval cards,
diff view, token figures, attachments, PWA shell, shortcut editor and the E2E option).

![Desktop, light](docs/screenshots/desktop-light.png)

## What is in Phase 1

- **Pair screen** — WebSocket endpoint + optional pairing code. On loopback Momo pairs the socket itself.
- **Rail** — `+ New session` and a session list of locally stored ids + titles (the wire has no session list
  yet). Desktop sidebar; a drawer under 48rem.
- **One socket per session** — every session opens its own WebSocket bound with `?session_id=`; up to three
  stay open, parallel answers stream at the same time.
- **Streaming transcript** — `assistant_chunk` deltas are appended, `assistant_final` replaces the text;
  Markdown via `@earendil-works/elanor-markdown`, code colour via Shiki (`@earendil-works/elanor-code-themes`),
  KaTeX for formulas; a muted working ticker with a small comet while Momo is thinking/writing.
- **Composer** — auto-growing textarea, `Enter` sends, `Shift+Enter` newline, drafts kept per session,
  **Stop** sends the `/stop` chat command.
- **Failed / retry** — an error event (or a dropped socket) marks the user row failed with the reason and a
  Retry button; a stream cut mid-answer is marked interrupted, never silently truncated.
- **Command palette** — `⌘K` / `Ctrl+K` (also `Ctrl+Shift+K`): new session, switch session, copy last
  answer, toggle theme, open settings; `↑`/`↓`/`Enter`/`Esc`.
- **Settings** — theme (System / Light / Dark), connection details, forget endpoint.
- **Pi palette and typography** — `@earendil-works/design-tokens` (`pi.css`), Niphra Sans/Mono from
  `@earendil-works/elanor-fonts`, Elanor components and icons.

## What is in Phase 2

- **History shim** — `server/shim.mjs` (Node, no dependencies) fronts the store Momo already exposes through
  `momo history list --json`, `momo history show <id> --json` and `momo models summary --json`. No Zig change,
  no restart of the running harness.
- **Saved sessions in the rail** — an **On Momo** section lists saved sessions from the shim; opening one
  replays its transcript and reuses the derived web session id so the conversation continues on the wire.
- **Model chip** — the title bar shows the default model from `momo models summary`; Settings lists the
  provider and whether a key is configured.
- **Persistence** — replayed histories and the shim URL survive a reload; live-only sessions stay ephemeral.

See `docs/protocol.md` §"Phase 2" for the decision and the live verification.

## What is in Phase 3

Everything here renders **only from wire events** — when the harness sends nothing, nothing is shown.

- **Tool cards** — `tool_call` / `tool_result` become compact cards (tool name, argument summary, status,
  duration); expanding shows arguments and result. `write`/`edit`-style calls and unified-diff results get a
  **diff view** (line numbers, `+`/`−`, added/removed counts). Shell calls show the command and output.
- **Thinking rows** — `assistant_thinking` (or `thinking`) deltas stream into a collapsed "Thought" row.
- **Approval cards** — `approval_request` shows the action + reason with **Approve / Deny**, which send
  `approval_response` back over the same socket.
- **Token and cost figures** — `usage` on `assistant_final` (or a standalone `usage` event) shows per-answer
  `in / out / $` and a session total in the title bar.
- **Attachments** — attach up to four text files (64 KB each) from the composer. The wire carries one
  `content` string, so files are inlined as fenced blocks after the message; the row shows the caption and
  chips.
- **PWA** — `manifest.webmanifest`, 192/512/maskable icons, and a **shell-only** service worker
  (`dist/sw.js`, precaches the entry shell + fonts, caches other same-origin assets on use, never caches
  API/history/session/model routes or cross-origin data).
- **Keyboard shortcut editor** — Settings lists the shortcuts (palette, settings, new session, focus
  composer, toggle theme); click a keycap and press a new combination. Conflicts are refused, defaults
  reset in one click; bindings persist in `localStorage`.
- **E2E option** — Settings → Encryption negotiates the web channel's own scheme (`payload.client_pub`
  X25519 key, `SHA-256("webchannel-e2e-v1" || shared)`, ChaCha20-Poly1305 with a 12-byte nonce). If the
  server returns no `agent_pub`, the UI says the connection stays plaintext.

### Which of these today's Momo binary actually sends

Checked against `10xdev4u-alt/momo` `main` (`63523fa`) and the live Altare sandbox (Phase 5 release
binary):

| Event | Emitted by `web.zig` today? |
|---|---|
| `assistant_chunk`, `assistant_final`, `error` | yes |
| `tool_call`, `tool_result`, `approval_request`, `approval_response` | **no** — in the spec, not handled in `web.zig` |
| `assistant_thinking`, `usage` | **no** — additive events this UI understands |
| `pairing_request.client_pub` / `payload.e2e` | yes — E2E works against the real channel |

`-Dweb_ui_events=true` adds only the HTTP endpoints `/api/v1/sessions|models|agents`; the published
release binary is built with flags off (`GET /api/v1/sessions` returned 404, `momo team` is not
compiled in). So on the current harness the tool, thinking, approval and token features stay hidden;
nothing is faked. `spike/mock-webchannel-server.mjs` emits them for the smoke test (`/tools…`,
`/approve…` triggers), and unit tests cover the reducer paths.

## Run it

```sh
npm install
npm run dev            # http://127.0.0.1:5173/momo-roam/
```

Pair with a running Momo/NullClaw gateway: put its web channel URL from `~/.nullclaw/config.json`
(`channels.web.accounts.default.path`, e.g. `ws://127.0.0.1:32123/ws-7974bfa467f70874`) into the endpoint
field and press **Connect**. The pairing code can be left empty on loopback; relay/token modes need it.

Start the history shim next to Momo (loopback by default; reads the same session store):

```sh
node server/shim.mjs --port 32124 --momo momo
```

Then put `http://127.0.0.1:32124` in the pair screen's **History shim** field (or Settings).

No Momo running? Use the mock:

```sh
node spike/mock-webchannel-server.mjs --port 32199 --path /ws-mock
# then pair with ws://127.0.0.1:32199/ws-mock in the UI
```

Production build is static-only:

```sh
npm run build          # tsc --noEmit && vite build → dist/
npm run preview        # serves dist/ with SPA fallback at http://127.0.0.1:4173/momo-roam/
```

The build is rooted at `/momo-roam/` — Vite `base`, the router basename, the service-worker scope and
the manifest `start_url`/`scope` all carry it — so the same `dist/` serves the app from
`https://momo.iac.indevs.in/momo-roam/` without path rewriting in front of it. The static server in
front of `dist/` must expose its files under `/momo-roam/…` and answer `/momo-roam/s/<id>` deep links
with `index.html`.

### Published at momo.iac.indevs.in/momo-roam

- Cloudflare tunnel `momo.iac.indevs.in` ingress on the sandbox: `^/ws-<secret>` → Momo web channel
  `127.0.0.1:32123`, `^/momo-roam-shim` → history shim `127.0.0.1:32124`, `^/momo-roam(/|$)` → static
  `127.0.0.1:8080`, everything else → Pi Roam `127.0.0.1:8799`.
- Pair with `wss://momo.iac.indevs.in/ws-b389340801efade9` and set the history shim to
  `https://momo.iac.indevs.in/momo-roam-shim` (run the shim loopback-only with
  `node server/shim.mjs --port 32124 --base /momo-roam-shim`; `--base` strips the prefix before
  routing `/health`, `/sessions`, `/history`, `/models`).
- The shim stays loopback-only, so the deployed page reaches it through the tunnel path rule rather
  than through `ssh -N -L 32124:127.0.0.1:32124`: Chromium blocks a public HTTPS origin from fetching a
  loopback address (`Permission was denied for this request to access the loopback address space`).

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Vite dev server |
| `npm run build` | typecheck + production build to `dist/` |
| `npm run preview` | serve `dist/` |
| `npm test` | Vitest: store reducers (chunk accumulation, final replacement, optimistic send, refusal/retry, stop, interruption, persistence) |
| `npm run spike:mock` | WebChannel v1 mock server (`spike/mock-webchannel-server.mjs`) |
| `npm run spike -- --url ws://127.0.0.1:32199/ws-mock` | Phase 0 probe (pair, send, delta==final, two sessions, `/stop`) |
| `npm run smoke` | Playwright/Chromium smoke of the built app against the mock (needs `npm run build`) |
| `npm run lighthouse` | Lighthouse 11 PWA audit (`installable-manifest`, `viewport`) against the built shell |
| `npm run icons` | Regenerate the PWA icons under `public/icons/` |
| `node scripts/live-check.mjs --url ws://127.0.0.1:32123/ws-<secret>` | Pair + one real answer in the browser against a real Momo channel |
| `node scripts/live-check.mjs --url … --shim http://127.0.0.1:32124` | Also replays a saved session from the shim and continues it |
| `node scripts/live-check.mjs --url … --e2e` | Toggles Encryption on before sending (verified against the sandbox gateway) |

The smoke writes `docs/screenshots/{desktop,mobile}-{light,dark}.png`, `mobile-drawer-dark.png`,
`offline-shell-dark.png` and the 2×2 review sheet `phase3-matrix.png`.

## How it is put together

```
src/
  protocol/envelope.ts        WebChannel v1 envelope shapes, parse/build, endpoint normalisation, e2e payload
  protocol/events.ts          tool_call / tool_result / approval_request / thinking / usage payload readers
  transport/session-socket.ts one WebSocket: pair, queue sends, chunk/final/error + Phase 3 events, E2E
  transport/transport.ts      socket per session (max 3), shared in-memory token, reconnect backoff
  history/shim.ts             history shim client (sessions, history, models) and URL/time helpers
  lib/history.ts              shim refresh, history open/load actions
  lib/e2e.ts                  X25519 + ChaCha20-Poly1305 client (matches web.zig derivation)
  lib/diff.ts                 unified-diff parser and bounded LCS line diff
  lib/attachments.ts          text-file validation and fenced inline encoding
  lib/shortcuts.ts            shortcut definitions, matching, conflict check, keycap formatting
server/shim.mjs               read-only HTTP front over `momo history …` / `momo models summary`
  store/types.ts              AppState, SessionState, Row (user, answer, tool, thinking, approval)
  store/reducers.ts           pure reducer: send / chunk / final / refused / retry / stop / tool / thinking /
                              approval / usage / e2e / shortcuts
  store/persistence.ts        localStorage ⇄ state (sessions, titles, endpoint, theme, drafts, shortcuts, e2e)
  store/store.ts              external store + useSyncExternalStore hook
  markdown/engines.ts         lazy Shiki highlighter + KaTeX engine
  components/                 PairScreen, Sidebar, TitleBar, Transcript, Composer, WorkingTicker,
                              CommandPalette, SettingsSheet, ToolCard, DiffView, ThinkingRow, ApprovalCard,
                              ShortcutEditor
  styles/app.css              layout, hairlines, responsive drawer, motion
  sw.template.js              shell service worker template (asset list injected at build)
public/                       manifest.webmanifest, icons, apple-touch-icon
spike/                        mock WebChannel v1 server + Phase 0 probe
docs/protocol.md              protocol findings and what the UI does about each gap
scripts/                      smoke.mjs (mock), live-check.mjs (real channel), lighthouse.mjs,
                              generate-icons.mjs
```

State lives outside components (a small external store) and every mutation goes through a reducer, so the
transport only dispatches actions and the reducers are covered by unit tests.

### What survives a reload

`localStorage["momo-roam:v1"]`: endpoint, session ids + titles, active session, theme, per-session drafts,
custom keyboard shortcuts and the E2E toggle. The access token is kept in memory only. **Live messages are
ephemeral** — the web channel has no history replay (the shim replays saved sessions as text).

## Licences

Momo Roam is MIT (`LICENSE`). Third-party licence files are kept under `licenses/`:

| Package | Version | Licence |
|---|---|---|
| `react`, `react-dom` | 19.3.0 | MIT |
| `@base-ui/react` | 1.9.0 | MIT |
| `@earendil-works/elanor-react` | 0.3.3 | MIT |
| `@earendil-works/elanor-markdown` | 0.3.1 | MIT |
| `@earendil-works/elanor-code-themes` | 0.1.1 | MIT |
| `@earendil-works/design-tokens` | 0.2.3 | ISC |
| `@earendil-works/elanor-icons-react` | 0.1.0 | Apache-2.0 |
| `@earendil-works/elanor-fonts` | 0.3.0 | OFL-1.1 |
| `katex` | 0.19.1 | MIT |
| `shiki` | 4.4.3 | MIT |
| `marked` | 18.3.0 | MIT |
| `@noble/ciphers` | 2.5.0 | MIT |
| `@noble/curves` | 2.5.2 | MIT |
| `@noble/hashes` | 2.5.1 | MIT |
