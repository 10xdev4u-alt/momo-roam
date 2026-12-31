import { IconButton } from '@earendil-works/elanor-react';
import { MenuIcon } from '@earendil-works/elanor-icons-react/menu';
import { SearchIcon } from '@earendil-works/elanor-icons-react/search';
import { store, useAppState } from '../store/store';
import { connectionLabel, formatCost, formatTokenCount } from '../lib/format';
import { isMacPlatform } from '../lib/theme';
import { shortModelName } from '../history/shim';

export function TitleBar() {
  const title = useAppState((s) =>
    s.activeSessionId ? (s.sessions[s.activeSessionId]?.title ?? 'Momo Roam') : 'Momo Roam',
  );
  const connection = useAppState((s) =>
    s.activeSessionId ? (s.sessions[s.activeSessionId]?.connection ?? 'idle') : 'idle',
  );
  const connectionError = useAppState((s) =>
    s.activeSessionId ? s.sessions[s.activeSessionId]?.connectionError : undefined,
  );
  const defaultModel = useAppState((s) => s.models?.defaultModel ?? '');
  const usage = useAppState((s) => (s.activeSessionId ? s.sessions[s.activeSessionId]?.usage : undefined));
  const e2e = useAppState((s) => (s.activeSessionId ? s.sessions[s.activeSessionId]?.e2e : undefined));
  const modKey = isMacPlatform() ? '⌘' : 'Ctrl+';
  const usageTotal = usage?.totalTokens ?? (usage ? (usage.promptTokens ?? 0) + (usage.completionTokens ?? 0) : undefined);

  return (
    <header className="titlebar">
      <IconButton
        aria-label="Open sessions"
        className="rail-toggle"
        onClick={() => store.dispatch({ type: 'overlay/set', overlay: 'drawer' })}
      >
        <MenuIcon />
      </IconButton>
      <h1 className="titlebar-title" title={title}>
        {title}
      </h1>
      <div className="titlebar-right">
        {usageTotal !== undefined && usageTotal > 0 && (
          <span className="model-chip usage-chip" data-testid="session-usage" title="Tokens reported by the harness for this session">
            {formatTokenCount(usageTotal)} tok{usage?.costUsd !== undefined ? ` · ${formatCost(usage.costUsd)}` : ''}
          </span>
        )}
        {e2e === 'on' && (
          <span className="model-chip e2e-chip" data-testid="e2e-chip" title="This session is end-to-end encrypted (X25519 + ChaCha20-Poly1305)">
            E2E
          </span>
        )}
        {defaultModel && (
          <span className="model-chip" data-testid="model-chip" title={defaultModel}>
            {shortModelName(defaultModel)}
          </span>
        )}
        <span
          className="conn-chip"
          data-state={connection}
          title={connectionError ?? connectionLabel(connection)}
          role="status"
        >
          <span className="status-dot" aria-hidden="true" />
          <span className="conn-label">{connectionLabel(connection)}</span>
        </span>
        <button
          type="button"
          className="palette-trigger"
          aria-label="Open command palette"
          onClick={() => store.dispatch({ type: 'overlay/set', overlay: 'palette' })}
        >
          <SearchIcon aria-hidden="true" />
          <span className="palette-trigger-text">Commands</span>
          <kbd className="keycap">{modKey}K</kbd>
        </button>
      </div>
    </header>
  );
}
