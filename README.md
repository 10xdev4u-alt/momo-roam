# Momo Roam

A Roam-like web UI for **Momo** (the NullClaw agent harness): pair with a Momo web channel, keep several
sessions side by side, and read streamed answers in a quiet, Pi-style transcript.

This repository holds **Phase 0** (protocol spike, `spike/`, findings in [`docs/protocol.md`](docs/protocol.md)),
**Phase 1** (the chat MVP in `src/`) and **Phase 2** (saved sessions, transcript replay and the model list
through the CLI-backed history shim in `server/shim.mjs`).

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

Out of scope for now (needs wire events Momo does not emit yet): tool cards, approvals, agents list.
See `docs/protocol.md` §"Phase 2" for the decision and the live verification.

## Run it

```sh
npm install
npm run dev            # http://127.0.0.1:5173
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
npm run preview        # serves dist/ with SPA fallback
```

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
| `node scripts/live-check.mjs --url ws://127.0.0.1:32123/ws-<secret>` | Pair + one real answer in the browser against a real Momo channel |
| `node scripts/live-check.mjs --url … --shim http://127.0.0.1:32124` | Also replays a saved session from the shim and continues it |

The smoke writes `docs/screenshots/{desktop,mobile}-{light,dark}.png` and `mobile-drawer-dark.png`.

## How it is put together

```
src/
  protocol/envelope.ts        WebChannel v1 envelope shapes, parse/build, endpoint normalisation
  transport/session-socket.ts one WebSocket: pair, queue sends, chunk/final/error events
  transport/transport.ts      socket per session (max 3), shared in-memory token, reconnect backoff
  history/shim.ts             history shim client (sessions, history, models) and URL/time helpers
  lib/history.ts              shim refresh, history open/load actions
server/shim.mjs               read-only HTTP front over `momo history …` / `momo models summary`
  store/types.ts              AppState, SessionState, Row
  store/reducers.ts           pure reducer: send / chunk / final / refused / retry / stop / interrupted
  store/persistence.ts        localStorage ⇄ state (sessions, titles, endpoint, theme, drafts)
  store/store.ts              external store + useSyncExternalStore hook
  markdown/engines.ts         lazy Shiki highlighter + KaTeX engine
  components/                 PairScreen, Sidebar, TitleBar, Transcript, Composer, WorkingTicker,
                              CommandPalette, SettingsSheet
  styles/app.css              layout, hairlines, responsive drawer, motion
spike/                        mock WebChannel v1 server + Phase 0 probe
docs/protocol.md              protocol findings and what the UI does about each gap
scripts/                      smoke.mjs (mock), live-check.mjs (real channel)
```

State lives outside components (a small external store) and every mutation goes through a reducer, so the
transport only dispatches actions and the reducers are covered by unit tests.

### What survives a reload

`localStorage["momo-roam:v1"]`: endpoint, session ids + titles, active session, theme, per-session drafts.
The access token is kept in memory only. **Messages are ephemeral** — the web channel has no history replay.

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
