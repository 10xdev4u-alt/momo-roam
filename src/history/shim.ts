import type {
  HistoryMessage,
  ModelProviderInfo,
  ModelsSummary,
  ServerSessionInfo,
} from '../store/types';

const REQUEST_TIMEOUT_MS = 8000;

interface RawSession {
  session_id?: unknown;
  ui_session_id?: unknown;
  message_count?: unknown;
  first_message_at?: unknown;
  last_message_at?: unknown;
}

interface RawHistory {
  session_id?: unknown;
  total?: unknown;
  messages?: unknown;
}

interface RawModels {
  default_provider?: unknown;
  default_model?: unknown;
  providers?: unknown;
}

interface RawError {
  error?: { code?: unknown; message?: unknown };
}

function errorFromBody(body: unknown, status: number): Error {
  if (body && typeof body === 'object' && 'error' in body) {
    const error = (body as RawError).error;
    if (error && typeof error.message === 'string' && error.message) return new Error(error.message);
  }
  return new Error(`History shim returned HTTP ${status}`);
}

async function getJson<T>(url: string): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { accept: 'application/json' },
    });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) throw errorFromBody(body, response.status);
    if (!body || typeof body !== 'object') throw new Error('History shim returned an empty response');
    return body as T;
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error('History shim timed out');
    }
    throw error instanceof Error ? error : new Error(String(error));
  } finally {
    clearTimeout(timer);
  }
}

/** Accept `host:port` or `http(s)://…[/base]`; returns a base URL with no trailing slash, or null. */
export function normalizeShimUrl(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) && !/^https?:\/\//i.test(trimmed)) return null;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (!url.hostname) return null;
    const pathname = url.pathname.replace(/\/+$/, '');
    return `${url.protocol}//${url.host}${pathname}`;
  } catch {
    return null;
  }
}

/** `agent:main:web:direct:s-abc` is the harness key for the web session id `s-abc`. */
export function deriveUiSessionId(sessionId: string): string {
  const match = /^agent:[^:]+:web:direct:(.+)$/.exec(sessionId);
  return match ? match[1] : sessionId;
}

/** Parse momo's `YYYY-MM-DD HH:MM:SS` (and ISO strings) into epoch milliseconds. */
export function parseHistoryTime(value: string | null | undefined, fallback: number): number {
  if (!value) return fallback;
  const normalized = value.includes('T') ? value : value.replace(' ', 'T');
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export async function fetchShimHealth(baseUrl: string): Promise<{ momo: string }> {
  const body = await getJson<{ momo?: unknown }>(`${baseUrl}/health`);
  return { momo: typeof body.momo === 'string' ? body.momo : '' };
}

export async function fetchSessions(baseUrl: string, limit = 50, offset = 0): Promise<ServerSessionInfo[]> {
  const body = await getJson<{ sessions?: unknown }>(
    `${baseUrl}/sessions?limit=${limit}&offset=${offset}`,
  );
  const raw = Array.isArray(body.sessions) ? (body.sessions as RawSession[]) : [];
  const sessions: ServerSessionInfo[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry.session_id !== 'string' || entry.session_id.length === 0) continue;
    const uiSessionId =
      typeof entry.ui_session_id === 'string' && entry.ui_session_id
        ? entry.ui_session_id
        : deriveUiSessionId(entry.session_id);
    sessions.push({
      sessionId: entry.session_id,
      uiSessionId,
      messageCount: typeof entry.message_count === 'number' ? entry.message_count : 0,
      firstMessageAt: typeof entry.first_message_at === 'string' ? entry.first_message_at : null,
      lastMessageAt: typeof entry.last_message_at === 'string' ? entry.last_message_at : null,
    });
  }
  return sessions;
}

export async function fetchHistory(
  baseUrl: string,
  sessionId: string,
  options: { limit?: number; offset?: number } = {},
): Promise<{ total: number; messages: HistoryMessage[] }> {
  const limit = options.limit ?? 200;
  const offset = options.offset ?? 0;
  const query = new URLSearchParams({ session_id: sessionId, limit: String(limit), offset: String(offset) });
  const body = await getJson<RawHistory>(`${baseUrl}/history?${query.toString()}`);
  const raw = Array.isArray(body.messages) ? body.messages : [];
  const messages: HistoryMessage[] = raw
    .filter((message): message is Record<string, unknown> => Boolean(message) && typeof message === 'object')
    .map((message) => ({
      role: typeof message.role === 'string' ? message.role : '',
      content: typeof message.content === 'string' ? message.content : '',
      createdAt: typeof message.created_at === 'string' ? message.created_at : null,
    }));
  return {
    total: typeof body.total === 'number' ? body.total : messages.length,
    messages,
  };
}

export async function fetchModels(baseUrl: string): Promise<ModelsSummary> {
  const body = await getJson<RawModels>(`${baseUrl}/models`);
  const providers: ModelProviderInfo[] = Array.isArray(body.providers)
    ? body.providers
        .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object')
        .filter((entry) => typeof entry.name === 'string' && entry.name.length > 0)
        .map((entry) => ({ name: entry.name as string, hasKey: Boolean(entry.has_key) }))
    : [];
  return {
    defaultProvider: typeof body.default_provider === 'string' ? body.default_provider : '',
    defaultModel: typeof body.default_model === 'string' ? body.default_model : '',
    providers,
  };
}

/** `custom:http://127.0.0.1:8686/v1/upstage/solar-mini-4-5:free` -> `solar-mini-4-5:free`. */
export function shortModelName(model: string): string {
  const parts = model.split('/').filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : model;
}
