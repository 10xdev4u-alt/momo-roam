import {
  DEFAULT_TITLE,
  type AppState,
  type SessionState,
  type ThemePref,
} from './types';

export const STORAGE_KEY = 'momo-roam:v1';

export interface PersistedSession {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
}

export interface PersistedState {
  v: 1;
  endpoint: string;
  sessions: PersistedSession[];
  activeSessionId: string | null;
  theme: ThemePref;
  drafts: Record<string, string>;
}

/**
 * Sessions, titles, the endpoint, the theme and drafts survive a reload.
 * Messages are ephemeral: the wire has no history replay yet.
 */
export function serialize(state: AppState): PersistedState {
  return {
    v: 1,
    endpoint: state.endpoint,
    sessions: state.sessionOrder
      .map((id) => state.sessions[id])
      .filter((session): session is SessionState => Boolean(session))
      .map(({ id, title, createdAt, updatedAt }) => ({ id, title, createdAt, updatedAt })),
    activeSessionId: state.activeSessionId,
    theme: state.theme,
    drafts: state.drafts,
  };
}

function isTheme(value: unknown): value is ThemePref {
  return value === 'system' || value === 'light' || value === 'dark';
}

/** Defensive read: anything malformed is dropped instead of breaking boot. */
export function deserialize(raw: unknown): AppState | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.v !== 1) return null;
  const endpoint = typeof obj.endpoint === 'string' ? obj.endpoint : '';
  const sessionOrder: string[] = [];
  const sessions: Record<string, SessionState> = {};
  if (Array.isArray(obj.sessions)) {
    for (const entry of obj.sessions) {
      if (!entry || typeof entry !== 'object') continue;
      const s = entry as Record<string, unknown>;
      if (typeof s.id !== 'string' || s.id.length === 0 || sessions[s.id]) continue;
      const createdAt = typeof s.createdAt === 'number' ? s.createdAt : Date.now();
      const updatedAt = typeof s.updatedAt === 'number' ? s.updatedAt : createdAt;
      sessions[s.id] = {
        id: s.id,
        title: typeof s.title === 'string' && s.title ? s.title : DEFAULT_TITLE,
        createdAt,
        updatedAt,
        rows: [],
        streaming: false,
        stopping: false,
        connection: 'idle',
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
  };
}
