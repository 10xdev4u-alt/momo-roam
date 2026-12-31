import { store } from '../store/store';
import { fetchHistory, fetchModels, fetchSessions } from '../history/shim';
import type { ServerSessionInfo } from '../store/types';

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Load the server session list and the model summary from the configured shim. */
export async function refreshShimData(): Promise<void> {
  const shimUrl = store.getState().shimUrl;
  if (!shimUrl) return;
  store.dispatch({ type: 'shim/status', status: 'loading' });
  const [sessionsResult, modelsResult] = await Promise.allSettled([
    fetchSessions(shimUrl),
    fetchModels(shimUrl),
  ]);
  if (store.getState().shimUrl !== shimUrl) return;
  let error: string | undefined;
  if (sessionsResult.status === 'fulfilled') {
    store.dispatch({ type: 'shim/sessions', sessions: sessionsResult.value });
  } else {
    error = messageOf(sessionsResult.reason);
  }
  if (modelsResult.status === 'fulfilled') {
    store.dispatch({ type: 'shim/models', summary: modelsResult.value });
  } else {
    store.dispatch({ type: 'shim/models', error: messageOf(modelsResult.reason) });
  }
  store.dispatch({ type: 'shim/status', status: error ? 'error' : 'ready', error });
}

/** Fetch one session's messages from the shim and replay them into the transcript. */
export async function loadHistory(sessionId: string, harnessSessionId?: string): Promise<void> {
  const state = store.getState();
  const shimUrl = state.shimUrl;
  const session = state.sessions[sessionId];
  const harnessId = harnessSessionId ?? session?.harnessSessionId ?? sessionId;
  if (!shimUrl) {
    store.dispatch({
      type: 'history/failed',
      sessionId,
      error: 'No history shim is configured',
      now: Date.now(),
    });
    return;
  }
  try {
    const result = await fetchHistory(shimUrl, harnessId);
    if (store.getState().shimUrl !== shimUrl) return;
    store.dispatch({
      type: 'history/loaded',
      sessionId,
      messages: result.messages,
      now: Date.now(),
    });
  } catch (error) {
    store.dispatch({
      type: 'history/failed',
      sessionId,
      error: messageOf(error),
      now: Date.now(),
    });
  }
}

/** Open (or create) the session the server knows as `info.sessionId` and load its transcript. */
export async function openServerSession(info: ServerSessionInfo): Promise<void> {
  const uiSessionId = info.uiSessionId || info.sessionId;
  store.dispatch({
    type: 'history/open',
    uiSessionId,
    harnessSessionId: info.sessionId,
    now: Date.now(),
  });
  await loadHistory(uiSessionId, info.sessionId);
}

/** Re-fetch the active session's transcript from the shim. */
export async function refreshActiveHistory(): Promise<void> {
  const state = store.getState();
  const sessionId = state.activeSessionId;
  if (!sessionId) return;
  await loadHistory(sessionId, state.sessions[sessionId]?.harnessSessionId);
}

/** Dispatch a shim URL change and refresh immediately when it validates. */
export function setShimUrl(url: string): void {
  store.dispatch({ type: 'shim/url-set', url });
  if (url) void refreshShimData();
}
