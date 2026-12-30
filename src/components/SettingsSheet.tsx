import { useEffect, type KeyboardEvent } from 'react';
import { Button } from '@earendil-works/elanor-react';
import { CloseIcon } from '@earendil-works/elanor-icons-react/close';
import { IconButton } from '@earendil-works/elanor-react';
import { store, useAppState } from '../store/store';
import { transport } from '../transport/instance';
import { connectionLabel } from '../lib/format';
import type { ThemePref } from '../store/types';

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
            Momo Roam 0.1.0 — Phase 1 chat MVP. Session ids and titles live in this browser&apos;s storage; messages
            are ephemeral because the web channel has no history replay yet. Streaming text arrives as deltas and is
            replaced by the final answer.
          </p>
        </section>
      </div>
    </div>
  );
}
