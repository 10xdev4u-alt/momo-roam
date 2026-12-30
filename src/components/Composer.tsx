import { useEffect, useRef } from 'react';
import { Button, IconButton, TextArea } from '@earendil-works/elanor-react';
import { SendIcon } from '@earendil-works/elanor-icons-react/send';
import { StopIcon } from '@earendil-works/elanor-icons-react/stop';
import { store, useAppState } from '../store/store';
import { sendToSession, stopSession } from '../lib/actions';

export function Composer() {
  const sessionId = useAppState((s) => s.activeSessionId);
  const draft = useAppState((s) => (s.activeSessionId ? (s.drafts[s.activeSessionId] ?? '') : ''));
  const pending = useAppState((s) =>
    s.activeSessionId ? Boolean(s.sessions[s.activeSessionId]?.pendingRequestId) : false,
  );
  const stopping = useAppState((s) => (s.activeSessionId ? Boolean(s.sessions[s.activeSessionId]?.stopping) : false));
  const fieldRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const textarea = fieldRef.current?.querySelector('textarea');
    if (!textarea) return;
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(textarea.scrollHeight, 200)}px`;
  }, [draft]);

  function submit() {
    if (!sessionId) return;
    const text = draft;
    if (!text.trim()) return;
    sendToSession(sessionId, text);
    const textarea = fieldRef.current?.querySelector('textarea');
    textarea?.focus();
  }

  return (
    <div className="composer-wrap">
      <form
        className="composer"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div className="composer-field" ref={fieldRef}>
          <TextArea
            className="composer-input"
            data-testid="composer-input"
            aria-label="Message Momo"
            placeholder="Message Momo…"
            rows={1}
            value={draft}
            onValueChange={(value) => {
              if (sessionId) store.dispatch({ type: 'session/draft', sessionId, text: String(value) });
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                submit();
              }
            }}
          />
        </div>
        <div className="composer-actions">
          {pending ? (
            <Button
              hierarchy="secondary"
              semantic="negative"
              iconStart={<StopIcon />}
              data-testid="stop-button"
              pending={stopping}
              onClick={() => sessionId && stopSession(sessionId)}
            >
              {stopping ? 'Stopping…' : 'Stop'}
            </Button>
          ) : (
            <IconButton
              type="submit"
              hierarchy="primary"
              aria-label="Send message"
              data-testid="send-button"
              disabled={!draft.trim()}
            >
              <SendIcon />
            </IconButton>
          )}
        </div>
      </form>
      <p className="composer-hint">
        <kbd className="keycap">Enter</kbd> to send · <kbd className="keycap">Shift</kbd>+<kbd className="keycap">Enter</kbd>{' '}
        for a new line
      </p>
    </div>
  );
}
