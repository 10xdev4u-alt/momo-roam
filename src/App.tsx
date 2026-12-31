import { useEffect, useRef } from 'react';
import { MarkdownEnginesProvider } from '@earendil-works/elanor-markdown/react';
import { engines } from './markdown/engines';
import { newId, store, useAppState } from './store/store';
import { effectiveShortcuts, matchShortcut } from './lib/shortcuts';
import { toggledTheme } from './lib/theme';
import { createNewSession } from './lib/actions';
import { transport } from './transport/instance';
import { applyTheme } from './lib/theme';
import { stripBase, withBase } from './lib/base';
import { refreshShimData } from './lib/history';
import { PairScreen } from './components/PairScreen';
import { Sidebar } from './components/Sidebar';
import { TitleBar } from './components/TitleBar';
import { Transcript } from './components/Transcript';
import { Composer } from './components/Composer';
import { CommandPalette } from './components/CommandPalette';
import { SettingsSheet } from './components/SettingsSheet';

function syncFromLocation(): void {
  const { pathname, search } = window.location;
  const local = stripBase(pathname);
  const state = store.getState();
  const match = local.match(/^\/s\/([^/]+)$/);
  if (match) {
    const id = decodeURIComponent(match[1]);
    if (state.sessions[id] && state.activeSessionId !== id) {
      store.dispatch({ type: 'session/select', id });
    }
  }
  const modal = new URLSearchParams(search).get('modal');
  if (modal === 'settings' && state.endpointValidated) {
    store.dispatch({ type: 'overlay/set', overlay: 'settings' });
  }
}

export function App() {
  const endpointValidated = useAppState((s) => s.endpointValidated);
  const endpoint = useAppState((s) => s.endpoint);
  const activeId = useAppState((s) => s.activeSessionId);
  const overlay = useAppState((s) => s.overlay);
  const theme = useAppState((s) => s.theme);
  const shimUrl = useAppState((s) => s.shimUrl);
  const e2e = useAppState((s) => s.e2e);
  const previousEndpoint = useRef(endpoint);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useEffect(() => {
    if (!endpointValidated || !shimUrl) return;
    void refreshShimData();
  }, [endpointValidated, shimUrl]);

  useEffect(() => {
    syncFromLocation();
    const onPop = () => syncFromLocation();
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    if (!endpointValidated) return;
    const url = new URL(window.location.href);
    url.pathname = withBase(activeId ? `/s/${encodeURIComponent(activeId)}` : '/');
    if (overlay === 'settings') url.searchParams.set('modal', 'settings');
    else url.searchParams.delete('modal');
    const next = `${url.pathname}${url.search}`;
    if (next !== `${window.location.pathname}${window.location.search}`) {
      window.history.replaceState(null, '', next);
    }
  }, [activeId, overlay, endpointValidated]);

  useEffect(() => {
    if (previousEndpoint.current !== endpoint) {
      previousEndpoint.current = endpoint;
      transport.reset();
    }
    if (endpoint && activeId) transport.ensure(activeId);
  }, [endpoint, activeId]);

  const previousE2e = useRef(e2e);
  useEffect(() => {
    if (previousE2e.current === e2e) return;
    previousE2e.current = e2e;
    if (!endpointValidated) return;
    // E2E is negotiated per socket, so a toggle reconnects the active session.
    transport.reset();
    if (activeId) transport.ensure(activeId);
  }, [e2e, endpointValidated, activeId]);

  useEffect(() => {
    if (!endpointValidated) return;
    const state = store.getState();
    if (state.sessionOrder.length === 0) {
      store.dispatch({ type: 'session/create', id: newId('s'), now: Date.now() });
    }
  }, [endpointValidated]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const state = store.getState();
      if (!state.endpointValidated) return;
      const matched = matchShortcut(event, effectiveShortcuts(state.shortcuts));
      if (!matched) return;
      if (matched === 'palette') {
        event.preventDefault();
        store.dispatch({ type: 'overlay/set', overlay: state.overlay === 'palette' ? null : 'palette' });
      } else if (matched === 'settings') {
        event.preventDefault();
        store.dispatch({ type: 'overlay/set', overlay: state.overlay === 'settings' ? null : 'settings' });
      } else if (matched === 'new-session') {
        event.preventDefault();
        createNewSession();
      } else if (matched === 'focus-composer') {
        event.preventDefault();
        document.querySelector<HTMLTextAreaElement>('[data-testid="composer-input"] textarea')?.focus();
      } else if (matched === 'toggle-theme') {
        event.preventDefault();
        store.dispatch({ type: 'theme/set', theme: toggledTheme(state.theme) });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!endpointValidated) {
    return (
      <MarkdownEnginesProvider engines={engines}>
        <PairScreen />
      </MarkdownEnginesProvider>
    );
  }

  return (
    <MarkdownEnginesProvider engines={engines}>
      <div className="app-frame">
        <Sidebar />
        <main className="main-area">
          <TitleBar />
          <Transcript />
          <Composer />
        </main>
      </div>
      {overlay === 'palette' && <CommandPalette />}
      {overlay === 'settings' && <SettingsSheet />}
    </MarkdownEnginesProvider>
  );
}
