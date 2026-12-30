export const PROTOCOL_VERSION = 1 as const;

export interface Envelope {
  v: 1;
  type: string;
  session_id: string;
  agent_id?: string;
  request_id?: string;
  payload?: Record<string, unknown>;
  content?: string;
  access_token?: string;
  auth_token?: string;
}

export interface PairingResultPayload {
  ok: boolean;
  client_id?: string;
  access_token?: string;
  token_type?: string;
  expires_in?: number;
  set_cookie?: string;
  e2e_required?: boolean;
  [key: string]: unknown;
}

export interface ErrorPayload {
  code?: string;
  message: string;
}

/** Parse one text frame; returns null for anything that is not a v1 envelope. */
export function parseEnvelope(raw: unknown): Envelope | null {
  if (typeof raw !== 'string') return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const obj = value as Record<string, unknown>;
  if (obj.v !== PROTOCOL_VERSION) return null;
  if (typeof obj.type !== 'string' || obj.type.length === 0) return null;
  if (typeof obj.session_id !== 'string') return null;
  return obj as unknown as Envelope;
}

export function payloadOf(env: Envelope): Record<string, unknown> {
  return env.payload && typeof env.payload === 'object' && !Array.isArray(env.payload) ? env.payload : {};
}

/** Momo writes content in `payload.content` and repeats it at the top level. */
export function contentOf(env: Envelope): string {
  const payload = payloadOf(env);
  if (typeof payload.content === 'string') return payload.content;
  if (typeof env.content === 'string') return env.content;
  return '';
}

export function errorOf(env: Envelope): ErrorPayload {
  const payload = payloadOf(env);
  const message = typeof payload.message === 'string' ? payload.message : 'Server error';
  const code = typeof payload.code === 'string' ? payload.code : undefined;
  return { code, message };
}

export function pairingResultOf(env: Envelope): PairingResultPayload {
  return payloadOf(env) as PairingResultPayload;
}

export function makePairingRequest(sessionId: string, pairingCode: string, requestId: string): Envelope {
  return {
    v: PROTOCOL_VERSION,
    type: 'pairing_request',
    session_id: sessionId,
    request_id: requestId,
    payload: { pairing_code: pairingCode },
  };
}

export function makeUserMessage(sessionId: string, accessToken: string, content: string, requestId: string): Envelope {
  return {
    v: PROTOCOL_VERSION,
    type: 'user_message',
    session_id: sessionId,
    request_id: requestId,
    payload: { content, access_token: accessToken },
  };
}

/** Append `session_id` to a ws:// or wss:// endpoint (the server binds the socket to it). */
export function withSessionId(endpoint: string, sessionId: string): string {
  const url = new URL(endpoint);
  url.searchParams.set('session_id', sessionId);
  return url.toString();
}

/** Normalise what a person typed into a ws:// URL; returns null when it cannot be one. */
export function normalizeEndpoint(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const withScheme = /^wss?:\/\//i.test(trimmed) ? trimmed : `ws://${trimmed}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== 'ws:' && url.protocol !== 'wss:') return null;
    if (!url.hostname) return null;
    return url.toString();
  } catch {
    return null;
  }
}
