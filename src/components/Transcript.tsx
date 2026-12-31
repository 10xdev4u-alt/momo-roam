import { useEffect, useRef, useState } from 'react';
import { Button, EmptyState } from '@earendil-works/elanor-react';
import { ContentCopyIcon } from '@earendil-works/elanor-icons-react/content-copy';
import { store, useAppState } from '../store/store';
import { sendToSession } from '../lib/actions';
import { loadHistory } from '../lib/history';
import { formatBytes } from '../lib/attachments';
import { formatClock, formatCost, formatTokenCount } from '../lib/format';
import type { AnswerRow, Row, UsageInfo, UserRow } from '../store/types';
import { AnswerMarkdown } from './AnswerMarkdown';
import { ApprovalCard } from './ApprovalCard';
import { ThinkingRow } from './ThinkingRow';
import { ToolCard } from './ToolCard';
import { WorkingTicker } from './WorkingTicker';

function rowSignature(row: Row): string {
  switch (row.kind) {
    case 'user':
      return `${row.id}:u:${row.text.length}:${row.status}`;
    case 'answer':
      return `${row.id}:a:${row.text.length}:${row.status}`;
    case 'thinking':
      return `${row.id}:t:${row.text.length}:${row.status}`;
    case 'tool':
      return `${row.id}:c:${row.status}:${row.result === undefined ? 0 : 1}`;
    case 'approval':
      return `${row.id}:p:${row.status}`;
  }
}

function usageParts(usage: UsageInfo): string[] {
  const parts: string[] = [];
  if (usage.promptTokens !== undefined) parts.push(`${formatTokenCount(usage.promptTokens)} in`);
  if (usage.completionTokens !== undefined) parts.push(`${formatTokenCount(usage.completionTokens)} out`);
  if (usage.totalTokens !== undefined && usage.promptTokens === undefined && usage.completionTokens === undefined) {
    parts.push(`${formatTokenCount(usage.totalTokens)} tokens`);
  }
  if (usage.costUsd !== undefined) parts.push(formatCost(usage.costUsd));
  return parts;
}

export function UsageLine({ usage, label = 'Tokens' }: { usage: UsageInfo; label?: string }) {
  const parts = usageParts(usage);
  if (parts.length === 0) return null;
  return (
    <span className="usage-line" data-testid="usage-line">
      <span className="usage-label">{label}</span>
      {parts.map((part) => (
        <span key={part} className="usage-part">
          {part}
        </span>
      ))}
    </span>
  );
}

function UserMessageRow({ row, sessionId }: { row: UserRow; sessionId: string }) {
  const attachments = row.attachments ?? [];
  return (
    <article className="row row-user" data-status={row.status} data-testid="row-user">
      <div className="sender-line">
        <span className="sender-name">You</span>
        <span className="row-time">{formatClock(row.createdAt)}</span>
      </div>
      <div className="user-text">{row.text}</div>
      {attachments.length > 0 && (
        <ul className="attach-list" aria-label="Attachments">
          {attachments.map((attachment) => (
            <li key={attachment.id} className="attach-chip" data-testid="attach-chip">
              <span className="attach-name">{attachment.name}</span>
              <span className="attach-size">{formatBytes(attachment.size)}</span>
            </li>
          ))}
        </ul>
      )}
      {row.status === 'sending' && <div className="row-meta">Sending…</div>}
      {row.status === 'failed' && (
        <div className="row-error" role="alert">
          <span>Not delivered{row.error ? ` — ${row.error}` : ''}</span>
          <Button
            hierarchy="tertiary"
            density="compact"
            data-testid="retry-button"
            onClick={() => sendToSession(sessionId, row.outgoing ?? row.text, row.id)}
          >
            Retry
          </Button>
        </div>
      )}
    </article>
  );
}

function AnswerMessageRow({ row, streaming }: { row: AnswerRow; streaming: boolean }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(timer);
  }, [copied]);

  const writing = streaming && row.status === 'streaming';
  return (
    <article className="row row-answer" data-status={row.status} data-testid="row-answer">
      <div className="sender-line">
        <span className="sender-mark" aria-hidden="true">
          ✦
        </span>
        <span className="sender-name">Momo</span>
        <span className="row-time">{formatClock(row.createdAt)}</span>
      </div>
      <AnswerMarkdown text={row.text} writing={writing} />
      {row.status === 'cancelled' && <div className="row-meta">Stopped</div>}
      {row.status === 'interrupted' && (
        <div className="row-meta row-meta-negative">Interrupted — the connection dropped before the answer finished</div>
      )}
      {(row.status === 'done' || row.usage) && (
        <div className="row-foot">
          {row.status === 'done' && (
            <button
              type="button"
              className="copy-button"
              aria-label="Copy answer"
              onClick={() => {
                void navigator.clipboard?.writeText(row.text).then(() => setCopied(true));
              }}
            >
              <ContentCopyIcon aria-hidden="true" />
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
          )}
          {row.usage && <UsageLine usage={row.usage} />}
        </div>
      )}
    </article>
  );
}

export function Transcript() {
  const activeId = useAppState((s) => s.activeSessionId);
  const session = useAppState((s) => (s.activeSessionId ? s.sessions[s.activeSessionId] : undefined));
  const connection = useAppState((s) =>
    s.activeSessionId ? s.sessions[s.activeSessionId]?.connection : undefined,
  );
  const connectionError = useAppState((s) =>
    s.activeSessionId ? s.sessions[s.activeSessionId]?.connectionError : undefined,
  );
  const scrollerRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);

  const rows = session?.rows ?? [];
  const lastRowSignature = rows.length > 0 ? rowSignature(rows[rows.length - 1]) : '';
  const startedAt = session?.rows.length
    ? (session.rows.find((row) => row.kind === 'user' && row.requestId === session.pendingRequestId)?.createdAt ??
      session.updatedAt)
    : 0;

  useEffect(() => {
    stickRef.current = true;
    const el = scrollerRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [activeId]);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el || !stickRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [activeId, rows.length, lastRowSignature]);

  const onScroll = () => {
    const el = scrollerRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  const pending = Boolean(session?.pendingRequestId);
  const historyStatus = session?.historyStatus ?? 'idle';
  const historyLoading = historyStatus === 'loading';
  const tickerLabel = session?.stopping ? 'Stopping…' : session?.streaming ? 'Momo is writing…' : 'Momo is thinking…';

  const offline = connection === 'error' || connection === 'disconnected';

  return (
    <>
      {offline && (
        <div className="conn-banner" role="alert" data-testid="connection-banner">
          <span>{connectionError ?? 'Connection lost'} — reconnecting…</span>
          <button
            type="button"
            className="conn-banner-action"
            onClick={() => store.dispatch({ type: 'endpoint/forget' })}
          >
            Change endpoint
          </button>
        </div>
      )}
      <div className="transcript" ref={scrollerRef} onScroll={onScroll} data-testid="transcript">
        <div className="transcript-column">
          {rows.length === 0 && !pending && !historyLoading && historyStatus !== 'error' && (
            <EmptyState.Root className="transcript-empty">
              <EmptyState.Body>
                <EmptyState.Copy>
                  <EmptyState.Title level={2}>Say something to Momo</EmptyState.Title>
                  <EmptyState.Description>
                    Answers stream in here. Sessions and titles stay in this browser; add the history shim to replay
                    saved sessions from Momo.
                  </EmptyState.Description>
                </EmptyState.Copy>
              </EmptyState.Body>
            </EmptyState.Root>
          )}

          {historyLoading && rows.length === 0 && (
            <div className="row-meta" data-testid="history-loading">
              Loading history…
            </div>
          )}

          {historyStatus === 'error' && (
            <div className="row-error" role="alert" data-testid="history-error">
              <span>Could not load history{session?.historyError ? ` — ${session.historyError}` : ''}</span>
              <Button
                hierarchy="tertiary"
                density="compact"
                data-testid="history-retry"
                onClick={() => {
                  if (activeId) void loadHistory(activeId);
                }}
              >
                Retry
              </Button>
            </div>
          )}

          {activeId &&
            rows.map((row) => {
              switch (row.kind) {
                case 'user':
                  return <UserMessageRow key={row.id} row={row} sessionId={activeId} />;
                case 'answer':
                  return <AnswerMessageRow key={row.id} row={row} streaming={Boolean(session?.streaming)} />;
                case 'thinking':
                  return <ThinkingRow key={row.id} row={row} />;
                case 'tool':
                  return <ToolCard key={row.id} row={row} />;
                case 'approval':
                  return <ApprovalCard key={row.id} row={row} sessionId={activeId} />;
              }
            })}

          {pending && session && <WorkingTicker label={tickerLabel} startedAt={startedAt || session.updatedAt} />}
        </div>
      </div>
    </>
  );
}
