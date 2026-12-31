import { useEffect, useRef } from 'react';
import { MarkdownEnginesProvider } from '@earendil-works/elanor-markdown/react';
import { engines } from './markdown/engines';
import { newId, store, useAppState } from './store/store';
import { transport } from './transport/instance';
import { applyTheme } from './lib/theme';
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
  const state = store.getState();
  const match = pathname.match(/^\/s\/([^/]+)$/);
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
    url.pathname = activeId ? `/s/${encodeURIComponent(activeId)}` : '/';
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

  useEffect(() => {
    if (!endpointValidated) return;
    const state = store.getState();
    if (state.sessionOrder.length === 0) {
      store.dispatch({ type: 'session/create', id: newId('s'), now: Date.now() });
    }
  }, [endpointValidated]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      if (mod && key === 'k') {
        event.preventDefault();
        const state = store.getState();
        store.dispatch({ type: 'overlay/set', overlay: state.overlay === 'palette' ? null : 'palette' });
      } else if (mod && key === ',') {
        const state = store.getState();
        if (!state.endpointValidated) return;
        event.preventDefault();
        store.dispatch({ type: 'overlay/set', overlay: state.overlay === 'settings' ? null : 'settings' });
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
