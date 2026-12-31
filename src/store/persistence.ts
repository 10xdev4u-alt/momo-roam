import {
  DEFAULT_TITLE,
  type AppState,
  type Row,
  type SessionState,
  type ShortcutMap,
  type ThemePref,
} from './types';

export const STORAGE_KEY = 'momo-roam:v1';

export interface PersistedSession {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  origin?: 'history';
  harnessSessionId?: string;
  rows?: Row[];
}

export interface PersistedState {
  v: 1;
  endpoint: string;
  sessions: PersistedSession[];
  activeSessionId: string | null;
  theme: ThemePref;
  drafts: Record<string, string>;
  shimUrl?: string;
  e2e?: boolean;
  shortcuts?: ShortcutMap;
}

function persistedRows(session: SessionState): Row[] | undefined {
  if (session.origin !== 'history' || session.rows.length === 0) return undefined;
  const rows: Row[] = [];
  for (const row of session.rows) {
    if (row.kind === 'user') {
      rows.push({ ...row, status: row.status === 'failed' ? 'failed' : 'sent' });
    } else if (row.kind === 'answer') {
      rows.push({ ...row, status: row.status === 'streaming' ? 'done' : row.status });
    }
  }
  return rows;
}

/**
 * Sessions, titles, the endpoint, the theme, drafts and the history shim URL survive a reload.
 * Replayed history rows are cached for history-origin sessions; live-only sessions stay ephemeral
 * until the harness persists them.
 */
export function serialize(state: AppState): PersistedState {
  return {
    v: 1,
    endpoint: state.endpoint,
    sessions: state.sessionOrder
      .map((id) => state.sessions[id])
      .filter((session): session is SessionState => Boolean(session))
      .map((session) => {
        const entry: PersistedSession = {
          id: session.id,
          title: session.title,
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
        };
        if (session.origin === 'history') {
          entry.origin = 'history';
          if (session.harnessSessionId) entry.harnessSessionId = session.harnessSessionId;
          const rows = persistedRows(session);
          if (rows) entry.rows = rows;
        }
        return entry;
      }),
    activeSessionId: state.activeSessionId,
    theme: state.theme,
    drafts: state.drafts,
    shimUrl: state.shimUrl || undefined,
    e2e: state.e2e || undefined,
    shortcuts: Object.keys(state.shortcuts).length > 0 ? state.shortcuts : undefined,
  };
}

function isTheme(value: unknown): value is ThemePref {
  return value === 'system' || value === 'light' || value === 'dark';
}

function readRows(raw: unknown): Row[] {
  if (!Array.isArray(raw)) return [];
  const rows: Row[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const row = entry as Record<string, unknown>;
    if (typeof row.id !== 'string' || typeof row.text !== 'string') continue;
    const createdAt = typeof row.createdAt === 'number' ? row.createdAt : Date.now();
    if (row.kind === 'user') {
      rows.push({
        id: row.id,
        kind: 'user',
        text: row.text,
        status: row.status === 'failed' ? 'failed' : 'sent',
        error: typeof row.error === 'string' ? row.error : undefined,
        requestId: typeof row.requestId === 'string' ? row.requestId : `history-${row.id}`,
        createdAt,
      });
    } else if (row.kind === 'answer') {
      const status =
        row.status === 'cancelled' || row.status === 'interrupted' ? row.status : ('done' as const);
      rows.push({ id: row.id, kind: 'answer', text: row.text, status, createdAt });
    }
  }
  return rows;
}

/** Defensive read: anything malformed is dropped instead of breaking boot. */
export function deserialize(raw: unknown): AppState | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.v !== 1) return null;
  const endpoint = typeof obj.endpoint === 'string' ? obj.endpoint : '';
  const shimUrl = typeof obj.shimUrl === 'string' ? obj.shimUrl : '';
  const sessionOrder: string[] = [];
  const sessions: Record<string, SessionState> = {};
  if (Array.isArray(obj.sessions)) {
    for (const entry of obj.sessions) {
      if (!entry || typeof entry !== 'object') continue;
      const s = entry as Record<string, unknown>;
      if (typeof s.id !== 'string' || s.id.length === 0 || sessions[s.id]) continue;
      const createdAt = typeof s.createdAt === 'number' ? s.createdAt : Date.now();
      const updatedAt = typeof s.updatedAt === 'number' ? s.updatedAt : createdAt;
      const origin = s.origin === 'history' ? ('history' as const) : ('local' as const);
      const rows = origin === 'history' ? readRows(s.rows) : [];
      sessions[s.id] = {
        id: s.id,
        title: typeof s.title === 'string' && s.title ? s.title : DEFAULT_TITLE,
        createdAt,
        updatedAt,
        rows,
        streaming: false,
        stopping: false,
        connection: 'idle',
        e2e: 'off',
        origin,
        harnessSessionId: typeof s.harnessSessionId === 'string' ? s.harnessSessionId : undefined,
        historyStatus: origin === 'history' ? (rows.length > 0 ? 'ready' : 'idle') : 'idle',
      };
      sessionOrder.push(s.id);
    }
  }
  const activeId =
    typeof obj.activeSessionId === 'string' && sessions[obj.activeSessionId]
      ? obj.activeSessionId
      : (sessionOrder[0] ?? null);
  const drafts: Record<string, string> = {};
  if (obj.drafts && typeof obj.drafts === 'object') {
    for (const [id, text] of Object.entries(obj.drafts as Record<string, unknown>)) {
      if (sessions[id] && typeof text === 'string') drafts[id] = text;
    }
  }
  const shortcuts: ShortcutMap = {};
  if (obj.shortcuts && typeof obj.shortcuts === 'object') {
    for (const [id, binding] of Object.entries(obj.shortcuts as Record<string, unknown>)) {
      if (typeof binding === 'string' && binding.length > 0 && binding.length <= 40) shortcuts[id] = binding;
    }
  }
  return {
    endpoint,
    endpointValidated: endpoint.length > 0,
    pairingCode: '',
    sessions,
    sessionOrder,
    activeSessionId: activeId,
    theme: isTheme(obj.theme) ? obj.theme : 'system',
    drafts,
    overlay: null,
    shimUrl,
    shimStatus: shimUrl ? 'loading' : 'off',
    serverSessions: [],
    models: null,
    e2e: obj.e2e === true,
    shortcuts,
  };
}
