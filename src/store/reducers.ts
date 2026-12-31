import {
  DEFAULT_TITLE,
  type AnswerRow,
  type Attachment,
  type AppState,
  type ApprovalRow,
  type ApprovalStatus,
  type ConnectionPhase,
  type HistoryMessage,
  type ModelsSummary,
  type Overlay,
  type Row,
  type ServerSessionInfo,
  type SessionState,
  type ShimStatus,
  type ThinkingRow,
  type ThemePref,
  type ToolRow,
  type UsageInfo,
  type UserRow,
  createSession,
} from './types';
import { parseHistoryTime } from '../history/shim';

export type Action =
  | { type: 'hydrate'; state: AppState }
  | { type: 'endpoint/set'; endpoint: string; pairingCode: string }
  | { type: 'endpoint/forget' }
  | { type: 'session/create'; id: string; now: number; title?: string }
  | { type: 'session/select'; id: string }
  | { type: 'session/delete'; id: string }
  | { type: 'session/connection'; sessionId: string; connection: ConnectionPhase; error?: string }
  | { type: 'session/e2e'; sessionId: string; state: 'off' | 'on' | 'unsupported' }
  | { type: 'session/draft'; sessionId: string; text: string }
  | {
      type: 'message/send';
      sessionId: string;
      text: string;
      requestId: string;
      rowId: string;
      now: number;
      content?: string;
      attachments?: Attachment[];
    }
  | { type: 'message/retry'; sessionId: string; rowId: string; requestId: string; now: number }
  | { type: 'message/chunk'; sessionId: string; delta: string; now: number }
  | { type: 'message/final'; sessionId: string; text: string; usage?: UsageInfo; now: number }
  | { type: 'message/refused'; sessionId: string; requestId?: string; error: string; now: number }
  | { type: 'message/interrupted'; sessionId: string; error: string; now: number }
  | { type: 'message/stopSent'; sessionId: string; now: number }
  | { type: 'message/stopSettled'; sessionId: string; now: number }
  | { type: 'message/thinking'; sessionId: string; delta: string; now: number }
  | {
      type: 'message/tool-call';
      sessionId: string;
      callId?: string;
      name: string;
      args: Record<string, unknown>;
      now: number;
    }
  | {
      type: 'message/tool-result';
      sessionId: string;
      callId?: string;
      name?: string;
      ok: boolean;
      result?: unknown;
      error?: string;
      durationMs?: number;
      now: number;
    }
  | {
      type: 'message/approval-request';
      sessionId: string;
      approvalId?: string;
      action: string;
      reason?: string;
      now: number;
    }
  | { type: 'message/approval-status'; sessionId: string; rowId: string; status: ApprovalStatus; error?: string }
  | { type: 'message/usage'; sessionId: string; usage: UsageInfo; now: number }
  | { type: 'overlay/set'; overlay: Overlay }
  | { type: 'theme/set'; theme: ThemePref }
  | { type: 'e2e/set'; enabled: boolean }
  | { type: 'shortcut/set'; id: string; binding: string }
  | { type: 'shortcuts/reset' }
  | { type: 'shim/url-set'; url: string }
  | { type: 'shim/status'; status: ShimStatus; error?: string }
  | { type: 'shim/sessions'; sessions: ServerSessionInfo[] }
  | { type: 'shim/models'; summary?: ModelsSummary | null; error?: string }
  | { type: 'history/open'; uiSessionId: string; harnessSessionId: string; now: number }
  | { type: 'history/loaded'; sessionId: string; messages: HistoryMessage[]; now: number }
  | { type: 'history/failed'; sessionId: string; error: string; now: number };

export function deriveTitle(text: string): string {
  const firstLine = text.trim().split(/\r?\n/)[0] ?? '';
  const clean = firstLine.replace(/\s+/g, ' ').trim();
  if (!clean) return DEFAULT_TITLE;
  return clean.length > 48 ? `${clean.slice(0, 47).trimEnd()}…` : clean;
}

function patchSession(state: AppState, id: string, patch: (session: SessionState) => SessionState): AppState {
  const session = state.sessions[id];
  if (!session) return state;
  return { ...state, sessions: { ...state.sessions, [id]: patch(session) } };
}

/** The answer currently being written, even when tool/thinking rows follow it. */
function findOpenAnswer(rows: Row[]): AnswerRow | undefined {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row.kind === 'answer') return row.status === 'streaming' ? row : undefined;
  }
  return undefined;
}

function closeThinking(rows: Row[]): Row[] {
  let changed = false;
  const next = rows.map((row) => {
    if (row.kind === 'thinking' && row.status === 'streaming') {
      changed = true;
      return { ...row, status: 'done' as const };
    }
    return row;
  });
  return changed ? next : rows;
}

function markPendingSent(session: SessionState, rows: Row[]): Row[] {
  if (!session.pendingRequestId) return rows;
  return rows.map((row) =>
    row.kind === 'user' && row.requestId === session.pendingRequestId && row.status === 'sending'
      ? { ...row, status: 'sent' as const }
      : row,
  );
}

function nextAnswerId(session: SessionState): string {
  return `${session.id}-a${session.rows.length}`;
}

function sumOptional(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined && b === undefined) return undefined;
  return (a ?? 0) + (b ?? 0);
}

export function addUsage(base: UsageInfo | undefined, extra: UsageInfo): UsageInfo {
  const merged: UsageInfo = {
    promptTokens: sumOptional(base?.promptTokens, extra.promptTokens),
    completionTokens: sumOptional(base?.completionTokens, extra.completionTokens),
    totalTokens: sumOptional(base?.totalTokens, extra.totalTokens),
    costUsd: sumOptional(base?.costUsd, extra.costUsd),
  };
  if (extra.totalTokens === undefined) {
    const prompt = merged.promptTokens;
    const completion = merged.completionTokens;
    if (prompt !== undefined || completion !== undefined) merged.totalTokens = (prompt ?? 0) + (completion ?? 0);
  }
  return merged;
}

function applyChunk(session: SessionState, delta: string, now: number): SessionState {
  const open = findOpenAnswer(session.rows);
  let rows: Row[];
  if (open) {
    rows = session.rows.map((row) => (row.id === open.id ? { ...open, text: open.text + delta } : row));
  } else {
    const answer: AnswerRow = {
      id: nextAnswerId(session),
      kind: 'answer',
      text: delta,
      status: 'streaming',
      createdAt: now,
    };
    rows = [...session.rows, answer];
  }
  rows = closeThinking(rows);
  rows = markPendingSent(session, rows);
  return { ...session, rows, streaming: true, updatedAt: now };
}

function applyThinking(session: SessionState, delta: string, now: number): SessionState {
  const rows = [...session.rows];
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row.kind === 'thinking' || row.kind === 'answer' || row.kind === 'tool') {
      if (row.kind === 'thinking' && row.status === 'streaming') {
        rows[i] = { ...row, text: row.text + delta };
        return { ...session, rows, streaming: true, updatedAt: now };
      }
      break;
    }
  }
  const thinking: ThinkingRow = {
    id: `${session.id}-t${session.rows.length}`,
    kind: 'thinking',
    text: delta,
    status: 'streaming',
    createdAt: now,
  };
  rows.push(thinking);
  return { ...session, rows, streaming: true, updatedAt: now };
}

function applyToolCall(
  session: SessionState,
  call: { callId?: string; name: string; args: Record<string, unknown> },
  now: number,
): SessionState {
  const tool: ToolRow = {
    id: `${session.id}-c${session.rows.length}`,
    kind: 'tool',
    toolCallId: call.callId,
    name: call.name,
    arguments: call.args,
    status: 'running',
    createdAt: now,
  };
  const rows = markPendingSent(session, [...closeThinking(session.rows), tool]);
  return { ...session, rows, streaming: true, updatedAt: now };
}

function applyToolResult(
  session: SessionState,
  result: { callId?: string; name?: string; ok: boolean; result?: unknown; error?: string; durationMs?: number },
  now: number,
): SessionState {
  const rows = [...session.rows];
  let index = -1;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row.kind !== 'tool') continue;
    if (result.callId && row.toolCallId) {
      if (row.toolCallId === result.callId) {
        index = i;
        break;
      }
      continue;
    }
    if (result.name && row.name !== result.name) continue;
    if (row.status === 'running') {
      index = i;
      break;
    }
  }
  if (index >= 0) {
    const tool = rows[index] as ToolRow;
    rows[index] = {
      ...tool,
      status: result.ok ? 'ok' : 'error',
      result: result.result,
      error: result.error,
      durationMs: result.durationMs ?? tool.durationMs,
    };
  } else {
    const tool: ToolRow = {
      id: `${session.id}-c${session.rows.length}`,
      kind: 'tool',
      toolCallId: result.callId,
      name: result.name ?? 'tool',
      arguments: {},
      status: result.ok ? 'ok' : 'error',
      result: result.result,
      error: result.error,
      durationMs: result.durationMs,
      createdAt: now,
    };
    rows.push(tool);
  }
  return { ...session, rows, updatedAt: now };
}

function applyApprovalRequest(
  session: SessionState,
  request: { approvalId?: string; action: string; reason?: string },
  now: number,
): SessionState {
  const approval: ApprovalRow = {
    id: `${session.id}-p${session.rows.length}`,
    kind: 'approval',
    approvalId: request.approvalId,
    action: request.action,
    reason: request.reason,
    status: 'pending',
    createdAt: now,
  };
  return { ...session, rows: [...closeThinking(session.rows), approval], updatedAt: now };
}

function applyUsage(session: SessionState, usage: UsageInfo, now: number): SessionState {
  const rows = [...session.rows];
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row.kind === 'answer') {
      rows[i] = { ...row, usage: addUsage(row.usage, usage) };
      break;
    }
  }
  return { ...session, rows, usage: addUsage(session.usage, usage), updatedAt: now };
}

function applyFinal(session: SessionState, text: string, usage: UsageInfo | undefined, now: number): SessionState {
  const open = findOpenAnswer(session.rows);
  const finalStatus = session.stopping ? 'cancelled' : 'done';
  let rows: Row[];
  if (open) {
    const nextText = text.length > 0 ? text : open.text;
    rows = session.rows.map((row) => (row.id === open.id ? { ...open, text: nextText, status: finalStatus } : row));
  } else if (text.length > 0) {
    const answer: AnswerRow = {
      id: nextAnswerId(session),
      kind: 'answer',
      text,
      status: finalStatus,
      createdAt: now,
    };
    rows = [...session.rows, answer];
  } else {
    rows = session.rows;
  }
  rows = closeThinking(rows);
  rows = rows.map((row) =>
    row.kind === 'tool' && row.status === 'running'
      ? { ...row, status: 'error' as const, error: row.error ?? 'The turn ended before this tool returned' }
      : row,
  );
  rows = markPendingSent(session, rows);
  const next: SessionState = {
    ...session,
    rows,
    streaming: false,
    stopping: false,
    pendingRequestId: undefined,
    updatedAt: now,
  };
  return usage ? applyUsage(next, usage, now) : next;
}

function failPending(session: SessionState, error: string): SessionState {
  const requestId = session.pendingRequestId;
  const open = findOpenAnswer(session.rows);
  const rows = session.rows.map((row): Row => {
    if (row.kind === 'user' && row.status === 'sending' && (!requestId || row.requestId === requestId)) {
      return { ...row, status: 'failed', error };
    }
    if (row.kind === 'answer' && open && row.id === open.id) {
      return { ...row, status: 'interrupted' };
    }
    return row;
  });
  return { ...session, rows, streaming: false, stopping: false, pendingRequestId: undefined };
}

export function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'hydrate':
      return action.state;

    case 'endpoint/set':
      return {
        ...state,
        endpoint: action.endpoint,
        pairingCode: action.pairingCode,
        endpointValidated: false,
        overlay: null,
      };

    case 'endpoint/forget':
      return { ...state, endpoint: '', endpointValidated: false, pairingCode: '', overlay: null };

    case 'session/create': {
      const now = action.now;
      const session = createSession(action.id, now, action.title ?? DEFAULT_TITLE);
      return {
        ...state,
        sessions: { ...state.sessions, [action.id]: session },
        sessionOrder: [action.id, ...state.sessionOrder.filter((id) => id !== action.id)],
        activeSessionId: action.id,
        overlay: null,
      };
    }

    case 'session/select': {
      if (!state.sessions[action.id]) return state;
      return { ...state, activeSessionId: action.id, overlay: null };
    }

    case 'session/delete': {
      if (!state.sessions[action.id]) return state;
      const sessions = { ...state.sessions };
      delete sessions[action.id];
      const sessionOrder = state.sessionOrder.filter((id) => id !== action.id);
      const drafts = { ...state.drafts };
      delete drafts[action.id];
      const activeSessionId =
        state.activeSessionId === action.id ? (sessionOrder[0] ?? null) : state.activeSessionId;
      return { ...state, sessions, sessionOrder, drafts, activeSessionId };
    }

    case 'session/connection': {
      if (!state.sessions[action.sessionId]) {
        return action.connection === 'connected' && !state.endpointValidated
          ? { ...state, endpointValidated: true }
          : state;
      }
      const next = patchSession(state, action.sessionId, (session) => ({
        ...session,
        connection: action.connection,
        connectionError: action.error,
      }));
      return action.connection === 'connected' && !state.endpointValidated
        ? { ...next, endpointValidated: true }
        : next;
    }

    case 'session/e2e':
      return patchSession(state, action.sessionId, (session) => ({
        ...session,
        e2e: action.state,
      }));

    case 'session/draft': {
      if (!state.sessions[action.sessionId]) return state;
      return { ...state, drafts: { ...state.drafts, [action.sessionId]: action.text } };
    }

    case 'message/send': {
      const session = state.sessions[action.sessionId];
      const text = action.text.trim();
      if (!session || !text) return state;
      const row: UserRow = {
        id: action.rowId,
        kind: 'user',
        text,
        status: 'sending',
        requestId: action.requestId,
        createdAt: action.now,
        ...(action.attachments && action.attachments.length > 0 ? { attachments: action.attachments } : {}),
        ...(action.content && action.content !== text ? { outgoing: action.content } : {}),
      };
      const title = session.title === DEFAULT_TITLE || session.title === '' ? deriveTitle(text) : session.title;
      return {
        ...state,
        sessions: {
          ...state.sessions,
          [action.sessionId]: {
            ...session,
            title,
            rows: [...session.rows, row],
            pendingRequestId: action.requestId,
            updatedAt: action.now,
          },
        },
        drafts: { ...state.drafts, [action.sessionId]: '' },
      };
    }

    case 'message/retry': {
      return patchSession(state, action.sessionId, (session) => {
        const target = session.rows.find((row) => row.id === action.rowId && row.kind === 'user');
        if (!target) return session;
        return {
          ...session,
          rows: session.rows.map((row) =>
            row.id === action.rowId && row.kind === 'user'
              ? { ...row, status: 'sending', error: undefined, requestId: action.requestId }
              : row,
          ),
          pendingRequestId: action.requestId,
          updatedAt: action.now,
        };
      });
    }

    case 'message/chunk':
      return patchSession(state, action.sessionId, (session) => applyChunk(session, action.delta, action.now));

    case 'message/thinking':
      return patchSession(state, action.sessionId, (session) => applyThinking(session, action.delta, action.now));

    case 'message/tool-call':
      return patchSession(state, action.sessionId, (session) =>
        applyToolCall(session, { callId: action.callId, name: action.name, args: action.args }, action.now),
      );

    case 'message/tool-result':
      return patchSession(state, action.sessionId, (session) =>
        applyToolResult(
          session,
          {
            callId: action.callId,
            name: action.name,
            ok: action.ok,
            result: action.result,
            error: action.error,
            durationMs: action.durationMs,
          },
          action.now,
        ),
      );

    case 'message/approval-request':
      return patchSession(state, action.sessionId, (session) =>
        applyApprovalRequest(
          session,
          { approvalId: action.approvalId, action: action.action, reason: action.reason },
          action.now,
        ),
      );

    case 'message/approval-status':
      return patchSession(state, action.sessionId, (session) => ({
        ...session,
        rows: session.rows.map((row) =>
          row.id === action.rowId && row.kind === 'approval'
            ? { ...row, status: action.status, error: action.error }
            : row,
        ),
        updatedAt: Date.now(),
      }));

    case 'message/usage':
      return patchSession(state, action.sessionId, (session) => applyUsage(session, action.usage, action.now));

    case 'message/final':
      if (action.text.length === 0 && !findOpenAnswer(state.sessions[action.sessionId]?.rows ?? [])) {
        return state;
      }
      return patchSession(state, action.sessionId, (session) =>
        applyFinal(session, action.text, action.usage, action.now),
      );

    case 'message/refused':
      return patchSession(state, action.sessionId, (session) => {
        const target = action.requestId
          ? session.rows.find((row) => row.kind === 'user' && row.requestId === action.requestId)
          : session.pendingRequestId
            ? session.rows.find((row) => row.kind === 'user' && row.requestId === session.pendingRequestId)
            : undefined;
        if (!target) {
          return { ...session, connectionError: action.error };
        }
        const failed = failPending(
          { ...session, pendingRequestId: target.kind === 'user' ? target.requestId : session.pendingRequestId },
          action.error,
        );
        return { ...failed, updatedAt: action.now };
      });

    case 'message/interrupted':
      return patchSession(state, action.sessionId, (session) => {
        const open = findOpenAnswer(session.rows);
        if (!open) {
          const pending = session.rows.find((row) => row.kind === 'user' && row.status === 'sending');
          if (!pending) return session;
          return { ...failPending(session, action.error), updatedAt: action.now };
        }
        const rows = markPendingSent(
          session,
          session.rows.map((row) => (row.id === open.id ? { ...open, status: 'interrupted' as const } : row)),
        );
        return {
          ...session,
          rows,
          streaming: false,
          stopping: false,
          pendingRequestId: undefined,
          updatedAt: action.now,
        };
      });

    case 'message/stopSent':
      return patchSession(state, action.sessionId, (session) => ({
        ...session,
        stopping: true,
        updatedAt: action.now,
      }));

    case 'message/stopSettled':
      return patchSession(state, action.sessionId, (session) => {
        const open = findOpenAnswer(session.rows);
        if (!open) return { ...session, stopping: false };
        return {
          ...session,
          rows: session.rows.map((row) => (row.id === open.id ? { ...open, status: 'cancelled' as const } : row)),
          streaming: false,
          stopping: false,
          pendingRequestId: undefined,
          updatedAt: action.now,
        };
      });

    case 'overlay/set':
      return { ...state, overlay: action.overlay };

    case 'theme/set':
      return { ...state, theme: action.theme };

    case 'e2e/set':
      return { ...state, e2e: action.enabled };

    case 'shortcut/set':
      return { ...state, shortcuts: { ...state.shortcuts, [action.id]: action.binding } };

    case 'shortcuts/reset':
      return { ...state, shortcuts: {} };

    case 'shim/url-set': {
      if (action.url === state.shimUrl) return state;
      return {
        ...state,
        shimUrl: action.url,
        shimStatus: action.url ? 'loading' : 'off',
        shimError: undefined,
        serverSessions: action.url ? state.serverSessions : [],
        models: action.url ? state.models : null,
        modelsError: action.url ? state.modelsError : undefined,
      };
    }

    case 'shim/status':
      return { ...state, shimStatus: action.status, shimError: action.error };

    case 'shim/sessions':
      return { ...state, serverSessions: action.sessions };

    case 'shim/models':
      return {
        ...state,
        models: action.summary ?? null,
        modelsError: action.summary ? undefined : action.error,
      };

    case 'history/open': {
      const existing = state.sessions[action.uiSessionId];
      if (existing) {
        return {
          ...state,
          sessions: {
            ...state.sessions,
            [action.uiSessionId]: {
              ...existing,
              origin: 'history',
              harnessSessionId: action.harnessSessionId,
              historyStatus: 'loading',
              historyError: undefined,
            },
          },
          activeSessionId: action.uiSessionId,
          overlay: null,
        };
      }
      const session: SessionState = {
        ...createSession(action.uiSessionId, action.now),
        origin: 'history',
        harnessSessionId: action.harnessSessionId,
        historyStatus: 'loading',
      };
      return {
        ...state,
        sessions: { ...state.sessions, [action.uiSessionId]: session },
        sessionOrder: [action.uiSessionId, ...state.sessionOrder.filter((id) => id !== action.uiSessionId)],
        activeSessionId: action.uiSessionId,
        overlay: null,
      };
    }

    case 'history/loaded':
      return patchSession(state, action.sessionId, (session) => {
        const built = buildHistoryRows(action.messages, action.now);
        const title =
          session.title && session.title !== DEFAULT_TITLE ? session.title : (built.title ?? session.title);
        const updatedAt = built.rows.length > 0 ? built.rows[built.rows.length - 1].createdAt : action.now;
        return {
          ...session,
          rows: built.rows,
          title,
          updatedAt,
          streaming: false,
          stopping: false,
          pendingRequestId: undefined,
          historyStatus: 'ready',
          historyError: undefined,
        };
      });

    case 'history/failed':
      return patchSession(state, action.sessionId, (session) => ({
        ...session,
        historyStatus: 'error',
        historyError: action.error,
        updatedAt: action.now,
      }));

    default:
      return state;
  }
}

export function openAnswer(session: SessionState | undefined): AnswerRow | undefined {
  return session ? findOpenAnswer(session.rows) : undefined;
}

function buildHistoryRows(messages: HistoryMessage[], now: number): { rows: Row[]; title: string | null } {
  const rows: Row[] = [];
  let title: string | null = null;
  messages.forEach((message, index) => {
    const text = message.content;
    if (typeof text !== 'string' || text.trim().length === 0) return;
    const createdAt = parseHistoryTime(message.createdAt, now);
    if (message.role === 'user') {
      rows.push({
        id: `h-${index}`,
        kind: 'user',
        text,
        status: 'sent',
        requestId: `history-${index}`,
        createdAt,
      });
      if (title === null) title = deriveTitle(text);
      return;
    }
    if (message.role === 'assistant') {
      rows.push({ id: `h-${index}`, kind: 'answer', text, status: 'done', createdAt });
    }
  });
  return { rows, title };
}
