import {
  contentOf,
  errorOf,
  makePairingRequest,
  makeUserMessage,
  pairingResultOf,
  parseEnvelope,
  withSessionId,
  type Envelope,
} from '../protocol/envelope';

export type SocketPhase = 'connecting' | 'pairing' | 'connected' | 'disconnected';

export interface SocketError {
  code?: string;
  message: string;
  requestId?: string;
}

export interface SocketEvents {
  onPhase(phase: SocketPhase, detail?: string): void;
  onPaired(token: string): void;
  onChunk(delta: string): void;
  onFinal(text: string): void;
  onError(error: SocketError): void;
  onClosed(detail: string): void;
}

interface Queued {
  content: string;
  requestId: string;
}

const OPEN = 1;
const CONNECTING = 0;
const PAIRING_TIMEOUT_MS = 6000;

/**
 * One WebSocket bound to one session id — WebChannel v1 semantics: a socket
 * pairs once, then sends `user_message` and receives `assistant_chunk` deltas
 * and an `assistant_final`. Messages sent before pairing are queued.
 */
export class SessionSocket {
  private ws: WebSocket | null = null;
  private token: string | null;
  private queued: Queued[] = [];
  private pairingTimer: ReturnType<typeof setTimeout> | null = null;
  private closedByUs = false;

  constructor(
    private readonly endpoint: string,
    readonly sessionId: string,
    private readonly events: SocketEvents,
    private readonly options: { token?: string | null; pairingCode?: string } = {},
  ) {
    this.token = options.token ?? null;
  }

  get connected(): boolean {
    return this.ws?.readyState === OPEN && Boolean(this.token);
  }

  get phase(): SocketPhase {
    if (!this.ws) return 'disconnected';
    if (this.ws.readyState === CONNECTING) return 'connecting';
    return this.token ? 'connected' : 'pairing';
  }

  connect(): void {
    this.closedByUs = false;
    this.events.onPhase('connecting');
    let ws: WebSocket;
    try {
      ws = new WebSocket(withSessionId(this.endpoint, this.sessionId));
    } catch {
      this.events.onError({ code: 'invalid_endpoint', message: 'Invalid WebSocket endpoint' });
      this.events.onPhase('disconnected');
      this.events.onClosed('invalid endpoint');
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      if (this.token) {
        this.events.onPhase('connected');
        this.flush();
      } else {
        this.requestPairing();
      }
    };
    ws.onmessage = (event: MessageEvent) => {
      if (this.ws !== ws) return;
      if (typeof event.data === 'string') this.handleFrame(event.data);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.clearPairingTimer();
      this.failQueued('Connection lost before the message was sent');
      this.events.onPhase('disconnected');
      if (!this.closedByUs) this.events.onClosed('socket closed');
    };
    ws.onerror = () => {};
  }

  /** Never drops a message: sends now when paired, otherwise queues for flush. */
  send(content: string, requestId: string): void {
    if (this.ws && this.ws.readyState === OPEN && this.token) {
      if (this.rawSend(makeUserMessage(this.sessionId, this.token, content, requestId))) return;
    }
    this.queued.push({ content, requestId });
  }

  close(): void {
    this.closedByUs = true;
    this.clearPairingTimer();
    const ws = this.ws;
    this.ws = null;
    if (ws && (ws.readyState === CONNECTING || ws.readyState === OPEN)) ws.close();
    this.failQueued('Connection closed');
    this.events.onPhase('disconnected');
  }

  private rawSend(envelope: Envelope): boolean {
    if (!this.ws || this.ws.readyState !== OPEN) return false;
    try {
      this.ws.send(JSON.stringify(envelope));
      return true;
    } catch {
      return false;
    }
  }

  private requestPairing(): void {
    this.events.onPhase('pairing');
    this.rawSend(
      makePairingRequest(this.sessionId, this.options.pairingCode ?? '', `pair-${this.sessionId}-${Date.now()}`),
    );
    this.clearPairingTimer();
    this.pairingTimer = setTimeout(() => {
      if (this.ws && !this.token) {
        this.events.onError({ code: 'pairing_timeout', message: 'No pairing response from the server' });
        this.events.onPhase('disconnected');
        this.events.onClosed('pairing timeout');
        this.close();
      }
    }, PAIRING_TIMEOUT_MS);
  }

  private flush(): void {
    if (!this.token) return;
    const pending = this.queued.splice(0);
    for (const item of pending) {
      if (!this.rawSend(makeUserMessage(this.sessionId, this.token, item.content, item.requestId))) {
        this.queued.push(item);
        this.events.onError({ code: 'send_failed', message: 'Could not send the message', requestId: item.requestId });
      }
    }
  }

  private failQueued(message: string): void {
    const pending = this.queued.splice(0);
    for (const item of pending) {
      this.events.onError({ code: 'disconnected', message, requestId: item.requestId });
    }
  }

  private handleFrame(raw: string): void {
    const env = parseEnvelope(raw);
    if (!env) return;
    switch (env.type) {
      case 'pairing_result': {
        const payload = pairingResultOf(env);
        if (payload.ok && typeof payload.access_token === 'string') {
          this.clearPairingTimer();
          this.token = payload.access_token;
          this.events.onPaired(payload.access_token);
          this.events.onPhase('connected');
          this.flush();
        } else {
          this.events.onError({ code: 'pairing_failed', message: 'The server refused to pair' });
        }
        break;
      }
      case 'assistant_chunk': {
        const delta = contentOf(env);
        if (delta.length > 0) this.events.onChunk(delta);
        break;
      }
      case 'assistant_final': {
        this.events.onFinal(contentOf(env));
        break;
      }
      case 'error': {
        const { code, message } = errorOf(env);
        if (code === 'unauthorized') this.token = null;
        this.events.onError({ code, message, requestId: env.request_id });
        break;
      }
      default:
        break;
    }
  }

  private clearPairingTimer(): void {
    if (this.pairingTimer) {
      clearTimeout(this.pairingTimer);
      this.pairingTimer = null;
    }
  }
}
