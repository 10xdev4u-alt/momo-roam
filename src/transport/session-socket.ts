import {
  contentOf,
  e2eOf,
  errorOf,
  makeApprovalResponse,
  makePairingRequest,
  makeUserMessage,
  pairingResultOf,
  parseEnvelope,
  withSessionId,
  type E2ePayload,
  type Envelope,
} from '../protocol/envelope';
import {
  approvalRequestOf,
  thinkingDeltaOf,
  toolCallOf,
  toolResultOf,
  usageOf,
  type ApprovalRequestEvent,
  type ToolCallEvent,
  type ToolResultEvent,
} from '../protocol/events';
import { createE2eClient, decryptE2e, deriveE2eKey, encryptE2e, type E2eClient } from '../lib/e2e';
import type { UsageInfo } from '../store/types';

export type SocketPhase = 'connecting' | 'pairing' | 'connected' | 'disconnected';

export type E2eState = 'off' | 'on' | 'unsupported';

export interface SocketError {
  code?: string;
  message: string;
  requestId?: string;
}

export interface SocketEvents {
  onPhase(phase: SocketPhase, detail?: string): void;
  onPaired(token: string): void;
  onE2e(state: E2eState): void;
  onChunk(delta: string): void;
  onThinking(delta: string): void;
  onToolCall(call: ToolCallEvent): void;
  onToolResult(result: ToolResultEvent): void;
  onApprovalRequest(request: ApprovalRequestEvent): void;
  onUsage(usage: UsageInfo): void;
  onFinal(text: string, usage?: UsageInfo): void;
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
 *
 * With E2E enabled (web.zig `client_pub`), the socket also handles encrypted
 * payloads: `payload.e2e = { alg, nonce, ciphertext }` on both directions.
 */
export class SessionSocket {
  private ws: WebSocket | null = null;
  private token: string | null;
  private queued: Queued[] = [];
  private pairingTimer: ReturnType<typeof setTimeout> | null = null;
  private closedByUs = false;
  private e2eClient: E2eClient | null = null;
  private e2eKey: Uint8Array | null = null;

  constructor(
    private readonly endpoint: string,
    readonly sessionId: string,
    private readonly events: SocketEvents,
    private readonly options: { token?: string | null; pairingCode?: string; e2e?: boolean } = {},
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

  private get wantsE2e(): boolean {
    return Boolean(this.options.e2e);
  }

  connect(): void {
    this.closedByUs = false;
    this.events.onPhase('connecting');
    // With E2E on, every socket re-pairs so the X25519 key exchange happens per connection.
    if (this.wantsE2e) {
      this.token = null;
      this.e2eClient = createE2eClient();
      this.e2eKey = null;
    } else {
      this.events.onE2e('off');
    }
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
      if (this.token && !this.wantsE2e) {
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
      if (this.sendMessage(content, requestId)) return;
    }
    this.queued.push({ content, requestId });
  }

  /** Send an `approval_response` for a pending approval card. */
  respondApproval(approved: boolean, requestId: string, reason?: string): boolean {
    return this.rawSend(makeApprovalResponse(this.sessionId, this.token, approved, requestId, reason));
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

  private sendMessage(content: string, requestId: string): boolean {
    if (!this.token) return false;
    if (this.e2eKey) {
      const encrypted = encryptE2e(this.e2eKey, JSON.stringify({ content }));
      return this.rawSend(makeUserMessage(this.sessionId, this.token, content, requestId, encrypted));
    }
    return this.rawSend(makeUserMessage(this.sessionId, this.token, content, requestId));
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
      makePairingRequest(
        this.sessionId,
        this.options.pairingCode ?? '',
        `pair-${this.sessionId}-${Date.now()}`,
        this.wantsE2e ? this.e2eClient?.publicKey : undefined,
      ),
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
      if (!this.sendMessage(item.content, item.requestId)) {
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

  /** Decrypt `payload.e2e` when present; returns null if the frame cannot be read. */
  private plaintextOf(payload: Record<string, unknown>): string | null {
    const encrypted: E2ePayload | null = e2eOf(payload);
    if (!encrypted) return contentOf({ v: 1, type: '', session_id: '', payload } as Envelope);
    if (!this.e2eKey) return null;
    try {
      const plain = decryptE2e(this.e2eKey, encrypted);
      const parsed: unknown = JSON.parse(plain);
      if (parsed && typeof parsed === 'object' && typeof (parsed as { content?: unknown }).content === 'string') {
        return (parsed as { content: string }).content;
      }
      return plain;
    } catch {
      this.events.onError({ code: 'e2e_decrypt_failed', message: 'Could not decrypt an encrypted frame' });
      return null;
    }
  }

  private handleFrame(raw: string): void {
    const env = parseEnvelope(raw);
    if (!env) return;
    const payload = env.payload && typeof env.payload === 'object' && !Array.isArray(env.payload) ? env.payload : {};
    switch (env.type) {
      case 'pairing_result': {
        const result = pairingResultOf(env);
        if (result.ok && typeof result.access_token === 'string') {
          this.clearPairingTimer();
          this.token = result.access_token;
          if (this.wantsE2e && this.e2eClient) {
            const e2e = result.e2e as { agent_pub?: unknown } | undefined;
            const agentPub = e2e && typeof e2e.agent_pub === 'string' ? e2e.agent_pub : null;
            if (agentPub) {
              this.e2eKey = deriveE2eKey(this.e2eClient, agentPub);
              this.events.onE2e('on');
            } else {
              this.events.onE2e('unsupported');
            }
          }
          this.events.onPaired(result.access_token);
          this.events.onPhase('connected');
          this.flush();
        } else {
          this.events.onError({ code: 'pairing_failed', message: 'The server refused to pair' });
        }
        break;
      }
      case 'assistant_chunk': {
        const delta = this.plaintextOf(payload);
        if (delta && delta.length > 0) this.events.onChunk(delta);
        break;
      }
      case 'assistant_final': {
        const text = this.plaintextOf(payload);
        if (text !== null) this.events.onFinal(text, usageOf(payload));
        break;
      }
      case 'assistant_thinking':
      case 'thinking': {
        const delta = thinkingDeltaOf(payload);
        if (delta.length > 0) this.events.onThinking(delta);
        break;
      }
      case 'tool_call': {
        const call = toolCallOf(payload);
        if (call) this.events.onToolCall(call);
        break;
      }
      case 'tool_result': {
        const result = toolResultOf(payload);
        if (result) this.events.onToolResult(result);
        break;
      }
      case 'approval_request': {
        const request = approvalRequestOf(payload);
        if (request) this.events.onApprovalRequest(request);
        break;
      }
      case 'usage': {
        const usage = usageOf(payload);
        if (usage) this.events.onUsage(usage);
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
