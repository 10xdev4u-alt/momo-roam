export type ThemePref = 'system' | 'light' | 'dark';

export type ConnectionPhase =
  | 'idle'
  | 'connecting'
  | 'pairing'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'error';

export interface Attachment {
  id: string;
  name: string;
  size: number;
  mime: string;
  text: string;
}

export interface UsageInfo {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  costUsd?: number;
}

export interface UserRow {
  id: string;
  kind: 'user';
  text: string;
  status: 'sending' | 'sent' | 'failed';
  error?: string;
  requestId: string;
  createdAt: number;
  attachments?: Attachment[];
  /** Wire text when attachments are inlined; `text` stays the caption shown in the row. */
  outgoing?: string;
}

export interface AnswerRow {
  id: string;
  kind: 'answer';
  text: string;
  status: 'streaming' | 'done' | 'cancelled' | 'interrupted';
  createdAt: number;
  usage?: UsageInfo;
}

export type ToolStatus = 'running' | 'ok' | 'error';

export interface ToolRow {
  id: string;
  kind: 'tool';
  toolCallId?: string;
  name: string;
  arguments: Record<string, unknown>;
  status: ToolStatus;
  result?: unknown;
  error?: string;
  durationMs?: number;
  createdAt: number;
}

export interface ThinkingRow {
  id: string;
  kind: 'thinking';
  text: string;
  status: 'streaming' | 'done';
  createdAt: number;
}

export type ApprovalStatus = 'pending' | 'sent' | 'approved' | 'denied' | 'failed';

export interface ApprovalRow {
  id: string;
  kind: 'approval';
  approvalId?: string;
  action: string;
  reason?: string;
  status: ApprovalStatus;
  error?: string;
  createdAt: number;
}

export type Row = UserRow | AnswerRow | ToolRow | ThinkingRow | ApprovalRow;

export type SessionOrigin = 'local' | 'history';
export type HistoryStatus = 'idle' | 'loading' | 'ready' | 'error';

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
  e2e: 'off' | 'on' | 'unsupported';
  usage?: UsageInfo;
  origin: SessionOrigin;
  harnessSessionId?: string;
  historyStatus: HistoryStatus;
  historyError?: string;
}

export type ShimStatus = 'off' | 'loading' | 'ready' | 'error';

export interface ServerSessionInfo {
  sessionId: string;
  uiSessionId: string;
  messageCount: number;
  firstMessageAt: string | null;
  lastMessageAt: string | null;
}

export interface HistoryMessage {
  role: string;
  content: string;
  createdAt: string | null;
}

export interface ModelProviderInfo {
  name: string;
  hasKey: boolean;
}

export interface ModelsSummary {
  defaultProvider: string;
  defaultModel: string;
  providers: ModelProviderInfo[];
}

export type Overlay = 'palette' | 'settings' | 'drawer' | null;

export type ShortcutMap = Record<string, string>;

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
  shimUrl: string;
  shimStatus: ShimStatus;
  shimError?: string;
  serverSessions: ServerSessionInfo[];
  models: ModelsSummary | null;
  modelsError?: string;
  e2e: boolean;
  shortcuts: ShortcutMap;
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
    e2e: 'off',
    origin: 'local',
    historyStatus: 'idle',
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
    shimUrl: '',
    shimStatus: 'off',
    serverSessions: [],
    models: null,
    e2e: false,
    shortcuts: {},
  };
}
