import type { UsageInfo } from '../store/types';

export type Payload = Record<string, unknown>;

export interface ToolCallEvent {
  callId?: string;
  name: string;
  args: Record<string, unknown>;
}

export interface ToolResultEvent {
  callId?: string;
  name?: string;
  ok: boolean;
  result?: unknown;
  error?: string;
  durationMs?: number;
}

export interface ApprovalRequestEvent {
  approvalId?: string;
  action: string;
  reason?: string;
}

function stringField(payload: Payload, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = payload[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return undefined;
}

function numberField(payload: Payload, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const value = payload[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return undefined;
}

function objectField(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  return {};
}

/**
 * `tool_call` payload from the WebChannel v1 spec: { name, arguments }.
 * Optional `id` / `call_id` links the matching `tool_result`.
 */
export function toolCallOf(payload: Payload): ToolCallEvent | null {
  const name = stringField(payload, 'name', 'tool');
  if (!name) return null;
  const rawArgs = payload.arguments ?? payload.args ?? payload.input;
  let args: Record<string, unknown> = {};
  if (typeof rawArgs === 'string') {
    try {
      const parsed: unknown = JSON.parse(rawArgs);
      args = objectField(parsed);
    } catch {
      args = { input: rawArgs };
    }
  } else {
    args = objectField(rawArgs);
  }
  return { callId: stringField(payload, 'id', 'call_id', 'callId', 'tool_call_id'), name, args };
}

/** `tool_result` payload from the spec: { ok, result?, error? }. */
export function toolResultOf(payload: Payload): ToolResultEvent | null {
  const hasOk = typeof payload.ok === 'boolean';
  const error = stringField(payload, 'error');
  if (!hasOk && error === undefined && payload.result === undefined) return null;
  return {
    callId: stringField(payload, 'id', 'call_id', 'callId', 'tool_call_id'),
    name: stringField(payload, 'name', 'tool'),
    ok: hasOk ? Boolean(payload.ok) : error === undefined,
    result: payload.result ?? payload.output,
    error,
    durationMs: numberField(payload, 'duration_ms', 'durationMs', 'duration'),
  };
}

/** `approval_request` payload from the spec: { action, reason? }. */
export function approvalRequestOf(payload: Payload): ApprovalRequestEvent | null {
  const action = stringField(payload, 'action', 'summary', 'name');
  if (!action) return null;
  return {
    approvalId: stringField(payload, 'id', 'approval_id', 'request_id'),
    action,
    reason: stringField(payload, 'reason', 'detail'),
  };
}

/** Delta text for a thinking row: `assistant_thinking` / `thinking` payload.content, or payload.thinking. */
export function thinkingDeltaOf(payload: Payload): string {
  const value = payload.content ?? payload.thinking ?? payload.delta;
  return typeof value === 'string' ? value : '';
}

/** Token/cost figures carried on a final or a dedicated `usage` event. */
export function usageOf(payload: Payload): UsageInfo | undefined {
  const raw = objectField(payload.usage);
  const source = Object.keys(raw).length > 0 ? raw : payload;
  const promptTokens = numberField(source, 'prompt_tokens', 'promptTokens', 'input_tokens', 'inputTokens');
  const completionTokens = numberField(
    source,
    'completion_tokens',
    'completionTokens',
    'output_tokens',
    'outputTokens',
  );
  const totalTokens = numberField(source, 'total_tokens', 'totalTokens');
  const costUsd = numberField(source, 'cost_usd', 'costUsd', 'cost');
  if (
    promptTokens === undefined &&
    completionTokens === undefined &&
    totalTokens === undefined &&
    costUsd === undefined
  ) {
    return undefined;
  }
  const usage: UsageInfo = { promptTokens, completionTokens, totalTokens, costUsd };
  if (usage.totalTokens === undefined && (promptTokens !== undefined || completionTokens !== undefined)) {
    usage.totalTokens = (promptTokens ?? 0) + (completionTokens ?? 0);
  }
  return usage;
}
