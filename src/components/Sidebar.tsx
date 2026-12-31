import { Button, IconButton } from '@earendil-works/elanor-react';
import { AddIcon } from '@earendil-works/elanor-icons-react/add';
import { CloseIcon } from '@earendil-works/elanor-icons-react/close';
import { SettingsIcon } from '@earendil-works/elanor-icons-react/settings';
import { store, useAppState } from '../store/store';
import { createNewSession } from '../lib/actions';
import { openServerSession, refreshShimData } from '../lib/history';
import { parseHistoryTime } from '../history/shim';
import { withBase } from '../lib/base';
import { connectionLabel, formatRelativeTime } from '../lib/format';
import type { ServerSessionInfo } from '../store/types';

function serverLabel(info: ServerSessionInfo): string {
  return info.uiSessionId || info.sessionId;
}

function serverMeta(info: ServerSessionInfo): string {
  const lastSeen = parseHistoryTime(info.lastMessageAt, Date.now());
  const messages = `${info.messageCount} msg${info.messageCount === 1 ? '' : 's'}`;
  return `${messages} · ${formatRelativeTime(lastSeen)}`;
}

export function Sidebar() {
  const order = useAppState((s) => s.sessionOrder);
  const sessions = useAppState((s) => s.sessions);
  const activeId = useAppState((s) => s.activeSessionId);
  const drawerOpen = useAppState((s) => s.overlay === 'drawer');
  const connection = useAppState((s) => (s.activeSessionId ? s.sessions[s.activeSessionId]?.connection : 'idle'));
  const shimUrl = useAppState((s) => s.shimUrl);
  const shimStatus = useAppState((s) => s.shimStatus);
  const shimError = useAppState((s) => s.shimError);
  const serverSessions = useAppState((s) => s.serverSessions);

  const closeDrawer = () => store.dispatch({ type: 'overlay/set', overlay: null });
  const unopenedServerSessions = serverSessions.filter((info) => !sessions[info.uiSessionId]);
  const openedServerCount = serverSessions.length - unopenedServerSessions.length;

  return (
    <>
      {drawerOpen && <div className="drawer-backdrop" onClick={closeDrawer} aria-hidden="true" />}
      <aside className="rail" data-open={drawerOpen || undefined} aria-label="Sessions">
        <div className="rail-head">
          <span className="wordmark">Momo Roam</span>
          <IconButton aria-label="Close sessions" className="rail-close" onClick={closeDrawer}>
            <CloseIcon />
          </IconButton>
        </div>

        <div className="rail-actions">
          <Button
            hierarchy="tertiary"
            iconStart={<AddIcon />}
            className="new-session"
            onClick={() => createNewSession()}
          >
            New session
          </Button>
        </div>

        <nav className="session-list" aria-label="Session list">
          {order.map((id) => {
            const session = sessions[id];
            if (!session) return null;
            const selected = id === activeId;
            return (
              <a
                key={id}
                href={withBase(`/s/${encodeURIComponent(id)}`)}
                className="session-row"
                data-selected={selected || undefined}
                aria-current={selected ? 'page' : undefined}
                onClick={(event) => {
                  event.preventDefault();
                  store.dispatch({ type: 'session/select', id });
                }}
              >
                <span className="session-title">{session.title}</span>
                {session.pendingRequestId && <span className="session-busy" aria-label="Answer in progress" />}
                <span className="session-time">{formatRelativeTime(session.updatedAt)}</span>
              </a>
            );
          })}

          {shimUrl && (
            <div className="rail-section" data-testid="server-sessions">
              <div className="rail-section-head">
                <span>On Momo</span>
                <span className="rail-section-count">
                  {shimStatus === 'loading' && unopenedServerSessions.length === 0
                    ? '…'
                    : `${unopenedServerSessions.length}`}
                </span>
              </div>
              {shimStatus === 'error' && (
                <button
                  type="button"
                  className="rail-hint rail-hint-negative"
                  role="alert"
                  onClick={() => void refreshShimData()}
                >
                  {shimError ?? 'History unavailable'} — retry
                </button>
              )}
              {shimStatus !== 'error' && unopenedServerSessions.length === 0 && (
                <p className="rail-hint">
                  {shimStatus === 'loading'
                    ? 'Loading history…'
                    : openedServerCount > 0
                      ? 'All saved sessions are listed above'
                      : 'No saved sessions yet'}
                </p>
              )}
              {unopenedServerSessions.map((info) => (
                <button
                  key={info.sessionId}
                  type="button"
                  className="session-row server-row"
                  data-testid="server-session-row"
                  title={info.sessionId}
                  onClick={() => void openServerSession(info)}
                >
                  <span className="session-title">{serverLabel(info)}</span>
                  <span className="session-time">{serverMeta(info)}</span>
                </button>
              ))}
            </div>
          )}
        </nav>

        <div className="rail-foot">
          <button
            type="button"
            className="rail-foot-btn"
            onClick={() => store.dispatch({ type: 'overlay/set', overlay: 'settings' })}
          >
            <SettingsIcon aria-hidden="true" />
            <span>Settings</span>
          </button>
          <span className="rail-status" data-state={connection ?? 'idle'}>
            <span className="status-dot" aria-hidden="true" />
            {connectionLabel(connection ?? 'idle')}
          </span>
        </div>
      </aside>
    </>
  );
}
