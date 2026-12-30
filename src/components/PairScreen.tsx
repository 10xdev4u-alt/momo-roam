import { useId, useState, type FormEvent } from 'react';
import { Button } from '@earendil-works/elanor-react';
import { normalizeEndpoint } from '../protocol/envelope';
import { store, useAppState } from '../store/store';
import { createNewSession } from '../lib/actions';

export function PairScreen() {
  const endpoint = useAppState((s) => s.endpoint);
  const connection = useAppState((s) => (s.activeSessionId ? s.sessions[s.activeSessionId]?.connection : undefined));
  const connectionError = useAppState((s) =>
    s.activeSessionId ? s.sessions[s.activeSessionId]?.connectionError : undefined,
  );
  const [url, setUrl] = useState(endpoint || 'ws://127.0.0.1:32123/');
  const [code, setCode] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const urlId = useId();
  const codeId = useId();

  const busy = connection === 'connecting' || connection === 'pairing';
  const statusMessage = localError ?? connectionError ?? (busy ? 'Connecting to Momo…' : null);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalized = normalizeEndpoint(url);
    if (!normalized) {
      setLocalError('Enter a ws:// or wss:// address');
      return;
    }
    setLocalError(null);
    if (store.getState().sessionOrder.length === 0) createNewSession();
    store.dispatch({ type: 'endpoint/set', endpoint: normalized, pairingCode: code.trim() });
  }

  return (
    <main className="pair-screen">
      <form className="pair-card" onSubmit={onSubmit} noValidate>
        <p className="pair-eyebrow">Momo Roam</p>
        <h1 className="pair-title">Connect to your Momo agent</h1>
        <p className="pair-lede">
          Point at a running Momo web channel. The address is the WebSocket URL from{' '}
          <code>~/.nullclaw/config.json</code> → <code>channels.web</code>.
        </p>

        <div className="pair-field">
          <label htmlFor={urlId}>WebSocket endpoint</label>
          <input
            id={urlId}
            className="pair-input"
            type="text"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="ws://127.0.0.1:32123/ws-…"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            autoFocus
          />
        </div>

        <div className="pair-field">
          <label htmlFor={codeId}>
            Pairing code <span className="pair-hint">— optional on loopback, required on relay</span>
          </label>
          <input
            id={codeId}
            className="pair-input"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            placeholder="6-digit code"
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
        </div>

        <div className="pair-actions">
          <Button hierarchy="primary" type="submit" pending={busy} disabled={busy}>
            {busy ? 'Connecting…' : 'Connect'}
          </Button>
          <span className="pair-status" data-state={connection ?? 'idle'} role={statusMessage ? 'alert' : 'status'}>
            {statusMessage}
          </span>
        </div>

        <ul className="pair-notes">
          <li>On loopback Momo pairs the socket itself, so the code can be left empty.</li>
          <li>Session ids and titles are kept in this browser; messages are ephemeral until Momo exposes history.</li>
        </ul>
      </form>
    </main>
  );
}
