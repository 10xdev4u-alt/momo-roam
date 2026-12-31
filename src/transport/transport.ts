import type { AppStore } from '../store/store';
import type { ConnectionPhase } from '../store/types';
import { SessionSocket, type E2eState, type SocketError, type SocketPhase } from './session-socket';
import type { ApprovalRequestEvent, ToolCallEvent, ToolResultEvent } from '../protocol/events';
import type { UsageInfo } from '../store/types';

interface Entry {
  socket: SessionSocket;
  lastUsed: number;
  phase: SocketPhase;
  connection: ConnectionPhase;
  sessionId: string;
}

const MAX_OPEN_SOCKETS = 3;
const STOP_GRACE_MS = 1500;
const RECONNECT_BASE_MS = 1200;
const RECONNECT_MAX_MS = 10000;

function isAuthError(code: string | undefined): boolean {
  return Boolean(code && (code.startsWith('pairing') || code === 'unauthorized' || code.startsWith('e2e')));
}

/**
 * Owns one SessionSocket per session id (capped at MAX_OPEN_SOCKETS), keeps the
 * pairing token in memory across sockets, and turns socket events into store
 * actions. Reconnects the active session with backoff after a drop.
 */
export class Transport {
  private entries = new Map<string, Entry>();
  private token: string | null = null;
  private reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private stopTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private reconnectDelay = RECONNECT_BASE_MS;
  private disposed = false;

  constructor(private readonly store: AppStore) {}

  dispose(): void {
    this.disposed = true;
    for (const timer of this.reconnectTimers.values()) clearTimeout(timer);
    for (const timer of this.stopTimers.values()) clearTimeout(timer);
    this.reconnectTimers.clear();
    this.stopTimers.clear();
    for (const entry of this.entries.values()) entry.socket.close();
    this.entries.clear();
  }

  /** Make sure a session has a live socket (unless one already is connecting/connected). */
  ensure(sessionId: string): void {
    if (this.disposed) return;
    const state = this.store.getState();
    const session = state.sessions[sessionId];
    if (!session || !state.endpoint) return;
    const existing = this.entries.get(sessionId);
    if (existing) {
      existing.lastUsed = Date.now();
      if (existing.phase !== 'disconnected') return;
      existing.socket.close();
      this.entries.delete(sessionId);
    }
    this.prune(sessionId);
    const entry: Entry = {
      socket: undefined as unknown as SessionSocket,
      lastUsed: Date.now(),
      phase: 'connecting',
      connection: 'connecting',
      sessionId,
    };
    const socket = new SessionSocket(state.endpoint, sessionId, this.eventsFor(entry), {
      token: this.token,
      pairingCode: state.pairingCode,
      e2e: state.e2e,
    });
    entry.socket = socket;
    this.entries.set(sessionId, entry);
    socket.connect();
  }

  /** Queue a user message on the session's socket. */
  send(sessionId: string, text: string, requestId: string): void {
    this.ensure(sessionId);
    let entry = this.entries.get(sessionId);
    if (!entry) this.ensure(sessionId);
    entry = this.entries.get(sessionId);
    if (!entry) {
      this.store.dispatch({
        type: 'message/refused',
        sessionId,
        requestId,
        error: 'No connection to the server',
        now: Date.now(),
      });
      return;
    }
    entry.lastUsed = Date.now();
    entry.socket.send(text, requestId);
  }

  /** Send an `approval_response` for an inline approval card. */
  respondApproval(sessionId: string, rowId: string, approvalId: string | undefined, approved: boolean): void {
    const entry = this.entries.get(sessionId);
    const sent = entry?.socket.respondApproval(approved, approvalId ?? rowId) ?? false;
    this.store.dispatch({
      type: 'message/approval-status',
      sessionId,
      rowId,
      status: sent ? (approved ? 'approved' : 'denied') : 'failed',
      error: sent ? undefined : 'No connection to the server',
    });
  }

  /** Stop the in-flight answer with the `/stop` chat command. */
  stop(sessionId: string): void {
    const now = Date.now();
    this.store.dispatch({ type: 'message/stopSent', sessionId, now });
    const entry = this.entries.get(sessionId);
    if (entry && entry.socket.connected) {
      entry.socket.send('/stop', `stop-${sessionId}-${now}`);
    }
    const existing = this.stopTimers.get(sessionId);
    if (existing) clearTimeout(existing);
    this.stopTimers.set(
      sessionId,
      setTimeout(() => {
        this.stopTimers.delete(sessionId);
        this.store.dispatch({ type: 'message/stopSettled', sessionId, now: Date.now() });
      }, STOP_GRACE_MS),
    );
  }

  /** Close every socket (endpoint changed or forgotten). */
  reset(): void {
    for (const timer of this.reconnectTimers.values()) clearTimeout(timer);
    this.reconnectTimers.clear();
    for (const timer of this.stopTimers.values()) clearTimeout(timer);
    this.stopTimers.clear();
    for (const entry of this.entries.values()) entry.socket.close();
    this.entries.clear();
    this.reconnectDelay = RECONNECT_BASE_MS;
  }

  private prune(keep: string): void {
    const open = [...this.entries.values()].filter((entry) => entry.phase !== 'disconnected');
    if (open.length < MAX_OPEN_SOCKETS) return;
    const state = this.store.getState();
    const candidates = open
      .filter((entry) => entry.sessionId !== keep)
      .sort((a, b) => {
        const aBusy = state.sessions[a.sessionId]?.streaming ? 1 : 0;
        const bBusy = state.sessions[b.sessionId]?.streaming ? 1 : 0;
        if (aBusy !== bBusy) return aBusy - bBusy;
        return a.lastUsed - b.lastUsed;
      });
    const evict = candidates[0];
    if (evict) {
      evict.socket.close();
      this.entries.delete(evict.sessionId);
    }
  }

  private eventsFor(entry: Entry) {
    const store = this.store;
    const isCurrent = () => this.entries.get(entry.sessionId) === entry;
    const sessionId = entry.sessionId;

    const setConnection = (connection: ConnectionPhase, error?: string) => {
      entry.connection = connection;
      store.dispatch({ type: 'session/connection', sessionId, connection, error });
    };

    return {
      onPhase: (phase: SocketPhase, detail?: string) => {
        if (!isCurrent()) return;
        entry.phase = phase;
        if (phase === 'connecting') setConnection('connecting');
        else if (phase === 'pairing') setConnection('pairing');
        else if (phase === 'connected') {
          this.reconnectDelay = RECONNECT_BASE_MS;
          setConnection('connected');
        } else if (phase === 'disconnected') {
          if (entry.connection !== 'error' && entry.connection !== 'disconnected') {
            setConnection('disconnected', detail);
          }
        }
      },
      onPaired: (token: string) => {
        this.token = token;
      },
      onE2e: (state: E2eState) => {
        if (!isCurrent()) return;
        store.dispatch({ type: 'session/e2e', sessionId, state });
      },
      onChunk: (delta: string) => {
        if (!isCurrent()) return;
        store.dispatch({ type: 'message/chunk', sessionId, delta, now: Date.now() });
      },
      onThinking: (delta: string) => {
        if (!isCurrent()) return;
        store.dispatch({ type: 'message/thinking', sessionId, delta, now: Date.now() });
      },
      onToolCall: (call: ToolCallEvent) => {
        if (!isCurrent()) return;
        store.dispatch({
          type: 'message/tool-call',
          sessionId,
          callId: call.callId,
          name: call.name,
          args: call.args,
          now: Date.now(),
        });
      },
      onToolResult: (result: ToolResultEvent) => {
        if (!isCurrent()) return;
        store.dispatch({
          type: 'message/tool-result',
          sessionId,
          callId: result.callId,
          name: result.name,
          ok: result.ok,
          result: result.result,
          error: result.error,
          durationMs: result.durationMs,
          now: Date.now(),
        });
      },
      onApprovalRequest: (request: ApprovalRequestEvent) => {
        if (!isCurrent()) return;
        store.dispatch({
          type: 'message/approval-request',
          sessionId,
          approvalId: request.approvalId,
          action: request.action,
          reason: request.reason,
          now: Date.now(),
        });
      },
      onUsage: (usage: UsageInfo) => {
        if (!isCurrent()) return;
        store.dispatch({ type: 'message/usage', sessionId, usage, now: Date.now() });
      },
      onFinal: (text: string, usage?: UsageInfo) => {
        if (!isCurrent()) return;
        this.clearStopTimer(sessionId);
        store.dispatch({ type: 'message/final', sessionId, text, usage, now: Date.now() });
      },
      onError: (error: SocketError) => {
        if (!isCurrent()) return;
        if (isAuthError(error.code)) {
          if (error.code === 'unauthorized') this.token = null;
          setConnection('error', error.message);
          this.scheduleReconnect(sessionId);
          return;
        }
        const session = store.getState().sessions[sessionId];
        if (session?.stopping && error.code === 'send_failed') {
          this.store.dispatch({ type: 'message/stopSettled', sessionId, now: Date.now() });
          return;
        }
        store.dispatch({
          type: 'message/refused',
          sessionId,
          requestId: error.requestId,
          error: error.message,
          now: Date.now(),
        });
      },
      onClosed: () => {
        if (!isCurrent()) return;
        entry.phase = 'disconnected';
        const session = store.getState().sessions[sessionId];
        if (session?.streaming) {
          this.clearStopTimer(sessionId);
          store.dispatch({
            type: 'message/interrupted',
            sessionId,
            error: 'Connection lost while the answer was streaming',
            now: Date.now(),
          });
        }
        if (entry.connection !== 'error') {
          setConnection('disconnected', 'Lost the connection to the server');
        }
        this.scheduleReconnect(sessionId);
      },
    };
  }

  private clearStopTimer(sessionId: string): void {
    const timer = this.stopTimers.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      this.stopTimers.delete(sessionId);
    }
  }

  private scheduleReconnect(sessionId: string): void {
    if (this.disposed || this.reconnectTimers.has(sessionId)) return;
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, RECONNECT_MAX_MS);
    const timer = setTimeout(() => {
      this.reconnectTimers.delete(sessionId);
      if (this.disposed) return;
      const state = this.store.getState();
      const session = state.sessions[sessionId];
      if (!state.endpoint || !session) return;
      const relevant = sessionId === state.activeSessionId || session.streaming || !state.endpointValidated;
      if (relevant) this.ensure(sessionId);
    }, delay);
    this.reconnectTimers.set(sessionId, timer);
  }
}
