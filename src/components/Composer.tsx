import { useEffect, useRef, useState } from 'react';
import { Button, IconButton, TextArea } from '@earendil-works/elanor-react';
import { AttachFileIcon } from '@earendil-works/elanor-icons-react/attach-file';
import { CloseIcon } from '@earendil-works/elanor-icons-react/close';
import { SendIcon } from '@earendil-works/elanor-icons-react/send';
import { StopIcon } from '@earendil-works/elanor-icons-react/stop';
import { store, useAppState } from '../store/store';
import { sendToSession, stopSession } from '../lib/actions';
import {
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_BYTES,
  formatBytes,
  readAttachment,
} from '../lib/attachments';
import type { Attachment } from '../store/types';

export function Composer() {
  const sessionId = useAppState((s) => s.activeSessionId);
  const draft = useAppState((s) => (s.activeSessionId ? (s.drafts[s.activeSessionId] ?? '') : ''));
  const pending = useAppState((s) =>
    s.activeSessionId ? Boolean(s.sessions[s.activeSessionId]?.pendingRequestId) : false,
  );
  const stopping = useAppState((s) => (s.activeSessionId ? Boolean(s.sessions[s.activeSessionId]?.stopping) : false));
  const fieldRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [attachError, setAttachError] = useState<string | null>(null);

  useEffect(() => {
    setAttachments([]);
    setAttachError(null);
  }, [sessionId]);

  useEffect(() => {
    const textarea = fieldRef.current?.querySelector('textarea');
    if (!textarea) return;
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(textarea.scrollHeight, 200)}px`;
  }, [draft]);

  async function addFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    const now = Date.now();
    const room = MAX_ATTACHMENTS - attachments.length;
    if (room <= 0) {
      setAttachError(`At most ${MAX_ATTACHMENTS} attachments per message`);
      return;
    }
    const picked = Array.from(files).slice(0, room);
    const results = await Promise.allSettled(picked.map((file, index) => readAttachment(file, now, index)));
    const added: Attachment[] = [];
    const errors: string[] = [];
    for (const result of results) {
      if (result.status === 'fulfilled') added.push(result.value);
      else errors.push(result.reason instanceof Error ? result.reason.message : String(result.reason));
    }
    if (added.length > 0) setAttachments((current) => [...current, ...added]);
    setAttachError(
      errors.length > 0
        ? errors.join(' · ')
        : files.length > room
          ? `Only ${MAX_ATTACHMENTS} attachments per message — the rest were skipped`
          : null,
    );
    if (fileRef.current) fileRef.current.value = '';
  }

  function submit() {
    if (!sessionId) return;
    if (!draft.trim() && attachments.length === 0) return;
    sendToSession(sessionId, draft, undefined, attachments);
    setAttachments([]);
    setAttachError(null);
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
        {attachments.length > 0 && (
          <ul className="attach-list composer-attachments" aria-label="Attached files">
            {attachments.map((attachment) => (
              <li key={attachment.id} className="attach-chip" data-testid="composer-attach-chip">
                <span className="attach-name">{attachment.name}</span>
                <span className="attach-size">{formatBytes(attachment.size)}</span>
                <button
                  type="button"
                  className="attach-remove"
                  aria-label={`Remove ${attachment.name}`}
                  data-testid="attach-remove"
                  onClick={() => setAttachments((current) => current.filter((item) => item.id !== attachment.id))}
                >
                  <CloseIcon aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="composer-row">
          <input
            ref={fileRef}
            type="file"
            multiple
            className="visually-hidden"
            data-testid="attach-input"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(event) => {
              void addFiles(event.target.files);
            }}
          />
          <IconButton
            type="button"
            hierarchy="tertiary"
            aria-label="Attach text files"
            data-testid="attach-button"
            title={`Attach text files (max ${MAX_ATTACHMENTS} × ${formatBytes(MAX_ATTACHMENT_BYTES)})`}
            onClick={() => fileRef.current?.click()}
          >
            <AttachFileIcon />
          </IconButton>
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
                disabled={!draft.trim() && attachments.length === 0}
              >
                <SendIcon />
              </IconButton>
            )}
          </div>
        </div>
      </form>
      {attachError && (
        <p className="composer-attach-error" role="alert" data-testid="attach-error">
          {attachError}
        </p>
      )}
      <p className="composer-hint">
        <kbd className="keycap">Enter</kbd> to send · <kbd className="keycap">Shift</kbd>+<kbd className="keycap">Enter</kbd>{' '}
        for a new line · attach text files inline
      </p>
    </div>
  );
}
