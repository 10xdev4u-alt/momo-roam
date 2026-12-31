import {
  DEFAULT_TITLE,
  type AnswerRow,
  type AppState,
  type ConnectionPhase,
  type HistoryMessage,
  type ModelsSummary,
  type Overlay,
  type Row,
  type ServerSessionInfo,
  type SessionState,
  type ShimStatus,
  type ThemePref,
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
  | { type: 'session/draft'; sessionId: string; text: string }
  | { type: 'message/send'; sessionId: string; text: string; requestId: string; rowId: string; now: number }
  | { type: 'message/retry'; sessionId: string; rowId: string; requestId: string; now: number }
  | { type: 'message/chunk'; sessionId: string; delta: string; now: number }
  | { type: 'message/final'; sessionId: string; text: string; now: number }
  | { type: 'message/refused'; sessionId: string; requestId?: string; error: string; now: number }
  | { type: 'message/interrupted'; sessionId: string; error: string; now: number }
  | { type: 'message/stopSent'; sessionId: string; now: number }
  | { type: 'message/stopSettled'; sessionId: string; now: number }
  | { type: 'overlay/set'; overlay: Overlay }
  | { type: 'theme/set'; theme: ThemePref }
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

function findOpenAnswer(rows: Row[]): AnswerRow | undefined {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row.kind === 'answer') return row.status === 'streaming' ? row : undefined;
  }
  return undefined;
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
  rows = markPendingSent(session, rows);
  return { ...session, rows, streaming: true, updatedAt: now };
}

function applyFinal(session: SessionState, text: string, now: number): SessionState {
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
  rows = markPendingSent(session, rows);
  return { ...session, rows, streaming: false, stopping: false, pendingRequestId: undefined, updatedAt: now };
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

    case 'message/final':
      if (action.text.length === 0 && !findOpenAnswer(state.sessions[action.sessionId]?.rows ?? [])) {
        return state;
      }
      return patchSession(state, action.sessionId, (session) => applyFinal(session, action.text, action.now));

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
          const pending = session.rows.find(
            (row) => row.kind === 'user' && row.status === 'sending',
          );
          if (!pending) return session;
          return { ...failPending(session, action.error), updatedAt: action.now };
        }
        const rows = markPendingSent(
          session,
          session.rows.map((row) => (row.id === open.id ? { ...open, status: 'interrupted' as const } : row)),
        );
        return { ...session, rows, streaming: false, stopping: false, pendingRequestId: undefined, updatedAt: action.now };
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
