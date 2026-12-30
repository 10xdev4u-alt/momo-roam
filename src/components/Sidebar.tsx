import { Button, IconButton } from '@earendil-works/elanor-react';
import { AddIcon } from '@earendil-works/elanor-icons-react/add';
import { CloseIcon } from '@earendil-works/elanor-icons-react/close';
import { SettingsIcon } from '@earendil-works/elanor-icons-react/settings';
import { store, useAppState } from '../store/store';
import { createNewSession } from '../lib/actions';
import { connectionLabel, formatRelativeTime } from '../lib/format';

export function Sidebar() {
  const order = useAppState((s) => s.sessionOrder);
  const sessions = useAppState((s) => s.sessions);
  const activeId = useAppState((s) => s.activeSessionId);
  const drawerOpen = useAppState((s) => s.overlay === 'drawer');
  const connection = useAppState((s) => (s.activeSessionId ? s.sessions[s.activeSessionId]?.connection : 'idle'));

  const closeDrawer = () => store.dispatch({ type: 'overlay/set', overlay: null });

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
            hierarchy="secondary"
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
                href={`/s/${encodeURIComponent(id)}`}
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
