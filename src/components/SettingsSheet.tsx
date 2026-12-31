import { useEffect, useState, type KeyboardEvent } from 'react';
import { Button } from '@earendil-works/elanor-react';
import { CloseIcon } from '@earendil-works/elanor-icons-react/close';
import { IconButton } from '@earendil-works/elanor-react';
import { store, useAppState } from '../store/store';
import { transport } from '../transport/instance';
import { connectionLabel } from '../lib/format';
import { refreshShimData, refreshActiveHistory, setShimUrl } from '../lib/history';
import { normalizeShimUrl, shortModelName } from '../history/shim';
import type { ThemePref } from '../store/types';
import { ShortcutEditor } from './ShortcutEditor';

const THEMES: Array<{ value: ThemePref; label: string }> = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

export function SettingsSheet() {
  const theme = useAppState((s) => s.theme);
  const endpoint = useAppState((s) => s.endpoint);
  const connection = useAppState((s) =>
    s.activeSessionId ? (s.sessions[s.activeSessionId]?.connection ?? 'idle') : 'idle',
  );
  const sessionCount = useAppState((s) => s.sessionOrder.length);
  const shimUrl = useAppState((s) => s.shimUrl);
  const shimStatus = useAppState((s) => s.shimStatus);
  const shimError = useAppState((s) => s.shimError);
  const serverSessions = useAppState((s) => s.serverSessions);
  const models = useAppState((s) => s.models);
  const modelsError = useAppState((s) => s.modelsError);
  const e2eEnabled = useAppState((s) => s.e2e);
  const sessionE2e = useAppState((s) =>
    s.activeSessionId ? (s.sessions[s.activeSessionId]?.e2e ?? 'off') : 'off',
  );
  const [shimDraft, setShimDraft] = useState(shimUrl);
  const [shimDraftError, setShimDraftError] = useState<string | null>(null);

  useEffect(() => {
    setShimDraft(shimUrl);
  }, [shimUrl]);

  const close = () => store.dispatch({ type: 'overlay/set', overlay: null });

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const onDialogKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') close();
  };

  const saveShim = () => {
    const trimmed = shimDraft.trim();
    if (!trimmed) {
      setShimDraftError(null);
      setShimUrl('');
      return;
    }
    const normalized = normalizeShimUrl(trimmed);
    if (!normalized) {
      setShimDraftError('Enter an http:// or https:// address');
      return;
    }
    setShimDraftError(null);
    setShimUrl(normalized);
  };

  const shimStatusLabel =
    shimStatus === 'off'
      ? 'Not configured'
      : shimStatus === 'loading'
        ? 'Loading…'
        : shimStatus === 'error'
          ? `Unavailable — ${shimError ?? 'request failed'}`
          : 'Connected';

  return (
    <div className="overlay" onClick={close}>
      <div
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        data-testid="settings-sheet"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={onDialogKey}
      >
        <header className="sheet-head">
          <h2>Settings</h2>
          <IconButton aria-label="Close settings" onClick={close}>
            <CloseIcon />
          </IconButton>
        </header>

        <section className="sheet-section">
          <h3>Theme</h3>
          <div className="segmented" role="group" aria-label="Theme">
            {THEMES.map((option) => (
              <button
                key={option.value}
                type="button"
                className="segmented-item"
                data-testid={`theme-${option.value}`}
                aria-pressed={theme === option.value}
                onClick={() => store.dispatch({ type: 'theme/set', theme: option.value })}
              >
                {option.label}
              </button>
            ))}
          </div>
        </section>

        <section className="sheet-section">
          <h3>Keyboard shortcuts</h3>
          <ShortcutEditor />
        </section>

        <section className="sheet-section">
          <h3>Encryption</h3>
          <p className="sheet-copy">
            End-to-end encryption uses the web channel&rsquo;s X25519 key exchange and ChaCha20-Poly1305 payloads
            (<code>payload.client_pub</code> at pair time). It only applies when the server advertises an{' '}
            <code>agent_pub</code>; otherwise the connection stays plaintext and says so below.
          </p>
          <div className="segmented" role="group" aria-label="End-to-end encryption">
            <button
              type="button"
              className="segmented-item"
              data-testid="e2e-off"
              aria-pressed={!e2eEnabled}
              onClick={() => store.dispatch({ type: 'e2e/set', enabled: false })}
            >
              Off
            </button>
            <button
              type="button"
              className="segmented-item"
              data-testid="e2e-on"
              aria-pressed={e2eEnabled}
              onClick={() => store.dispatch({ type: 'e2e/set', enabled: true })}
            >
              On
            </button>
          </div>
          <dl className="kv">
            <dt>Session</dt>
            <dd data-testid="e2e-status" data-state={sessionE2e}>
              {!e2eEnabled
                ? 'Off'
                : sessionE2e === 'on'
                  ? 'Encrypted'
                  : sessionE2e === 'unsupported'
                    ? 'Server does not offer an E2E key — sent in plaintext'
                    : 'Negotiating…'}
            </dd>
          </dl>
        </section>

        <section className="sheet-section">
          <h3>History &amp; models</h3>
          <p className="sheet-copy">
            The shim (<code>node server/shim.mjs</code>) reads Momo&apos;s session store through its CLI for the
            rail&apos;s saved-session list, transcript replay and the model list.
          </p>
          <div className="sheet-field">
            <label htmlFor="shim-url">Shim URL</label>
            <input
              id="shim-url"
              className="pair-input"
              type="text"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              placeholder="http://127.0.0.1:32124"
              data-testid="shim-url-input"
              value={shimDraft}
              onChange={(event) => setShimDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') saveShim();
              }}
            />
          </div>
          {shimDraftError && (
            <p className="sheet-copy sheet-error" role="alert">
              {shimDraftError}
            </p>
          )}
          <div className="sheet-actions sheet-actions-row">
            <Button hierarchy="secondary" onClick={saveShim} data-testid="shim-save">
              Save &amp; refresh
            </Button>
            {shimUrl && (
              <Button
                hierarchy="tertiary"
                onClick={() => {
                  void refreshShimData();
                  void refreshActiveHistory();
                }}
                data-testid="shim-refresh"
              >
                Refresh
              </Button>
            )}
          </div>
          <dl className="kv">
            <dt>Shim</dt>
            <dd data-testid="shim-status" data-state={shimStatus}>
              {shimStatusLabel}
            </dd>
            {shimUrl && (
              <>
                <dt>Saved sessions</dt>
                <dd data-testid="shim-session-count">{serverSessions.length}</dd>
              </>
            )}
            <dt>Model</dt>
            <dd data-testid="shim-model">
              {models?.defaultModel ? (
                <span title={models.defaultModel}>{shortModelName(models.defaultModel)}</span>
              ) : modelsError ? (
                <span className="sheet-error">{modelsError}</span>
              ) : (
                '—'
              )}
            </dd>
            {models?.defaultProvider && (
              <>
                <dt>Provider</dt>
                <dd>
                  <code className="kv-code">{models.defaultProvider}</code>
                </dd>
              </>
            )}
          </dl>
          {models && models.providers.length > 0 && (
            <ul className="model-provider-list" data-testid="shim-providers">
              {models.providers.map((provider) => (
                <li key={provider.name}>
                  <code className="kv-code">{provider.name}</code>
                  <span>{provider.hasKey ? 'key set' : 'no key'}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="sheet-section">
          <h3>Connection</h3>
          <dl className="kv">
            <dt>Endpoint</dt>
            <dd>
              <code className="kv-code">{endpoint}</code>
            </dd>
            <dt>Status</dt>
            <dd data-testid="settings-status">{connectionLabel(connection)}</dd>
            <dt>Sessions in this browser</dt>
            <dd>{sessionCount}</dd>
          </dl>
          <div className="sheet-actions">
            <Button
              hierarchy="tertiary"
              semantic="negative"
              onClick={() => {
                transport.reset();
                store.dispatch({ type: 'endpoint/forget' });
                close();
              }}
            >
              Disconnect and forget endpoint
            </Button>
          </div>
        </section>

        <section className="sheet-section">
          <h3>About</h3>
          <p className="sheet-copy">
            Momo Roam 0.1.0 — Phase 3. Session ids and titles live in this browser&apos;s storage; live messages
            are ephemeral until a history shim replays saved sessions from Momo. Streaming text arrives as deltas
            and is replaced by the final answer. Tool cards, approvals, thinking rows, diffs and token figures
            render only when the harness sends those events — nothing is invented when it does not.
          </p>
        </section>
      </div>
    </div>
  );
}
