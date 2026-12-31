import { newId, store } from '../store/store';
import { transport } from '../transport/instance';
import { composeOutgoing, outgoingTitle } from './attachments';
import type { Attachment } from '../store/types';

export function createNewSession(title?: string): string {
  const id = newId('s');
  store.dispatch({ type: 'session/create', id, now: Date.now(), title });
  return id;
}

export function sendToSession(
  sessionId: string,
  text: string,
  retryRowId?: string,
  attachments: Attachment[] = [],
): void {
  const outgoing = composeOutgoing(text, attachments);
  if (!outgoing) return;
  const requestId = newId('req');
  if (retryRowId) {
    store.dispatch({ type: 'message/retry', sessionId, rowId: retryRowId, requestId, now: Date.now() });
  } else {
    store.dispatch({
      type: 'message/send',
      sessionId,
      text: outgoingTitle(text, attachments),
      content: outgoing,
      attachments,
      requestId,
      rowId: newId('u'),
      now: Date.now(),
    });
  }
  transport.send(sessionId, outgoing, requestId);
}

export function stopSession(sessionId: string): void {
  transport.stop(sessionId);
}
