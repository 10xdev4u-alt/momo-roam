export type ThemePref = 'system' | 'light' | 'dark';

export type ConnectionPhase =
  | 'idle'
  | 'connecting'
  | 'pairing'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'error';

export interface UserRow {
  id: string;
  kind: 'user';
  text: string;
  status: 'sending' | 'sent' | 'failed';
  error?: string;
  requestId: string;
  createdAt: number;
}

export interface AnswerRow {
  id: string;
  kind: 'answer';
  text: string;
  status: 'streaming' | 'done' | 'cancelled' | 'interrupted';
  createdAt: number;
}

export type Row = UserRow | AnswerRow;

export interface SessionState {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  rows: Row[];
  streaming: boolean;
  stopping: boolean;
  pendingRequestId?: string;
  connection: ConnectionPhase;
  connectionError?: string;
}

export type Overlay = 'palette' | 'settings' | 'drawer' | null;

export interface AppState {
  endpoint: string;
  endpointValidated: boolean;
  pairingCode: string;
  sessions: Record<string, SessionState>;
  sessionOrder: string[];
  activeSessionId: string | null;
  theme: ThemePref;
  drafts: Record<string, string>;
  overlay: Overlay;
}

export const DEFAULT_TITLE = 'New session';

export function createSession(id: string, now: number, title: string = DEFAULT_TITLE): SessionState {
  return {
    id,
    title,
    createdAt: now,
    updatedAt: now,
    rows: [],
    streaming: false,
    stopping: false,
    connection: 'idle',
  };
}

export function createInitialState(): AppState {
  return {
    endpoint: '',
    endpointValidated: false,
    pairingCode: '',
    sessions: {},
    sessionOrder: [],
    activeSessionId: null,
    theme: 'system',
    drafts: {},
    overlay: null,
  };
}
