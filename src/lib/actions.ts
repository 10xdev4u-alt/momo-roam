import { newId, store } from '../store/store';
import { transport } from '../transport/instance';

export function createNewSession(title?: string): string {
  const id = newId('s');
  store.dispatch({ type: 'session/create', id, now: Date.now(), title });
  return id;
}

export function sendToSession(sessionId: string, text: string, retryRowId?: string): void {
  const trimmed = text.trim();
  if (!trimmed) return;
  const requestId = newId('req');
  if (retryRowId) {
    store.dispatch({ type: 'message/retry', sessionId, rowId: retryRowId, requestId, now: Date.now() });
  } else {
    store.dispatch({
      type: 'message/send',
      sessionId,
      text: trimmed,
      requestId,
      rowId: newId('u'),
      now: Date.now(),
    });
  }
  transport.send(sessionId, trimmed, requestId);
}

export function stopSession(sessionId: string): void {
  transport.stop(sessionId);
}
