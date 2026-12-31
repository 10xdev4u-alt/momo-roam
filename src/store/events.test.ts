import { describe, expect, it } from 'vitest';
import { reducer, type Action } from './reducers';
import { createInitialState, type AppState } from './types';

const T0 = 1_700_000_000_000;

function base(): AppState {
  let state = createInitialState();
  state = reducer(state, { type: 'endpoint/set', endpoint: 'ws://127.0.0.1:32123/ws-test', pairingCode: '' });
  state = reducer(state, { type: 'session/create', id: 's1', now: T0 });
  return state;
}

function apply(state: AppState, ...actions: Action[]): AppState {
  return actions.reduce((acc, action) => reducer(acc, action), state);
}

const send: Action = {
  type: 'message/send',
  sessionId: 's1',
  text: 'run the tests',
  requestId: 'req-1',
  rowId: 'u1',
  now: T0 + 10,
};

describe('thinking rows', () => {
  it('streams a collapsed thought row between the user row and the answer', () => {
    let state = apply(
      base(),
      send,
      { type: 'message/thinking', sessionId: 's1', delta: 'First, ', now: T0 + 20 },
      { type: 'message/thinking', sessionId: 's1', delta: 'check the build.', now: T0 + 30 },
    );
    let rows = state.sessions.s1.rows;
    expect(rows.map((row) => row.kind)).toEqual(['user', 'thinking']);
    expect(rows[1]).toMatchObject({ kind: 'thinking', text: 'First, check the build.', status: 'streaming' });

    state = apply(state, { type: 'message/chunk', sessionId: 's1', delta: 'Running now.', now: T0 + 40 });
    rows = state.sessions.s1.rows;
    expect(rows.map((row) => row.kind)).toEqual(['user', 'thinking', 'answer']);
    expect(rows[1]).toMatchObject({ kind: 'thinking', status: 'done' });
  });

  it('closes an open thought when the final arrives', () => {
    let state = apply(
      base(),
      send,
      { type: 'message/thinking', sessionId: 's1', delta: 'Thinking out loud', now: T0 + 20 },
    );
    state = apply(state, { type: 'message/final', sessionId: 's1', text: 'Done.', now: T0 + 50 });
    const rows = state.sessions.s1.rows;
    expect(rows.find((row) => row.kind === 'thinking')).toMatchObject({ status: 'done' });
    expect(rows.find((row) => row.kind === 'answer')).toMatchObject({ text: 'Done.', status: 'done' });
  });

  it('keeps appending answer chunks after a later tool row', () => {
    let state = apply(
      base(),
      send,
      { type: 'message/chunk', sessionId: 's1', delta: 'Part one. ', now: T0 + 20 },
      { type: 'message/tool-call', sessionId: 's1', callId: 'c1', name: 'shell', args: { command: 'ls' }, now: T0 + 30 },
      { type: 'message/chunk', sessionId: 's1', delta: 'Part two.', now: T0 + 40 },
    );
    const rows = state.sessions.s1.rows;
    expect(rows.map((row) => row.kind)).toEqual(['user', 'answer', 'tool']);
    expect(rows[1]).toMatchObject({ kind: 'answer', text: 'Part one. Part two.' });
  });
});

describe('tool cards', () => {
  it('pairs a tool_result with its tool_call by id', () => {
    const state = apply(
      base(),
      send,
      {
        type: 'message/tool-call',
        sessionId: 's1',
        callId: 'c1',
        name: 'shell',
        args: { command: 'zig build test' },
        now: T0 + 20,
      },
      {
        type: 'message/tool-result',
        sessionId: 's1',
        callId: 'c1',
        ok: true,
        result: 'all tests passed',
        durationMs: 2400,
        now: T0 + 30,
      },
    );
    const tool = state.sessions.s1.rows[1];
    expect(tool).toMatchObject({
      kind: 'tool',
      toolCallId: 'c1',
      name: 'shell',
      status: 'ok',
      result: 'all tests passed',
      durationMs: 2400,
    });
  });

  it('marks the tool failed with its error and keeps the error text', () => {
    const state = apply(
      base(),
      send,
      { type: 'message/tool-call', sessionId: 's1', name: 'read', args: { path: 'x.txt' }, now: T0 + 20 },
      { type: 'message/tool-result', sessionId: 's1', name: 'read', ok: false, error: 'No such file', now: T0 + 30 },
    );
    const tool = state.sessions.s1.rows[1];
    expect(tool).toMatchObject({ kind: 'tool', status: 'error', error: 'No such file' });
  });

  it('creates a standalone tool row when only a result arrives', () => {
    const state = apply(base(), send, {
      type: 'message/tool-result',
      sessionId: 's1',
      callId: 'c9',
      name: 'write',
      ok: true,
      result: 'wrote 200 bytes',
      now: T0 + 20,
    });
    expect(state.sessions.s1.rows[1]).toMatchObject({ kind: 'tool', name: 'write', status: 'ok' });
  });

  it('closes a still-running tool as failed when the turn ends', () => {
    const state = apply(
      base(),
      send,
      { type: 'message/tool-call', sessionId: 's1', name: 'shell', args: { command: 'sleep 99' }, now: T0 + 20 },
      { type: 'message/final', sessionId: 's1', text: 'Gave up waiting.', now: T0 + 40 },
    );
    expect(state.sessions.s1.rows[1]).toMatchObject({ kind: 'tool', status: 'error' });
  });
});

describe('approval cards', () => {
  it('adds a pending approval and marks it approved once answered', () => {
    let state = apply(base(), send, {
      type: 'message/approval-request',
      sessionId: 's1',
      approvalId: 'a-1',
      action: 'shell: rm -rf build',
      reason: 'clean the build directory',
      now: T0 + 20,
    });
    const approval = state.sessions.s1.rows[1];
    expect(approval).toMatchObject({ kind: 'approval', approvalId: 'a-1', status: 'pending' });

    state = apply(state, {
      type: 'message/approval-status',
      sessionId: 's1',
      rowId: approval.id,
      status: 'approved',
    });
    expect(state.sessions.s1.rows[1]).toMatchObject({ status: 'approved' });
  });
});

describe('usage figures', () => {
  it('attaches usage to the last answer and totals it per session', () => {
    const state = apply(
      base(),
      send,
      { type: 'message/chunk', sessionId: 's1', delta: 'Hi', now: T0 + 20 },
      {
        type: 'message/final',
        sessionId: 's1',
        text: 'Hi',
        usage: { promptTokens: 1200, completionTokens: 86, costUsd: 0.0004 },
        now: T0 + 30,
      },
    );
    const session = state.sessions.s1;
    expect(session.rows[1]).toMatchObject({
      kind: 'answer',
      usage: { promptTokens: 1200, completionTokens: 86, totalTokens: 1286, costUsd: 0.0004 },
    });
    expect(session.usage).toMatchObject({ promptTokens: 1200, completionTokens: 86, totalTokens: 1286 });
  });

  it('accepts a standalone usage event and accumulates it', () => {
    const state = apply(
      base(),
      send,
      { type: 'message/final', sessionId: 's1', text: 'One', now: T0 + 20 },
      { type: 'message/usage', sessionId: 's1', usage: { totalTokens: 100 }, now: T0 + 30 },
      { type: 'message/usage', sessionId: 's1', usage: { totalTokens: 50, costUsd: 0.01 }, now: T0 + 40 },
    );
    expect(state.sessions.s1.usage).toMatchObject({ totalTokens: 150, costUsd: 0.01 });
    expect(state.sessions.s1.rows[1]).toMatchObject({ kind: 'answer', usage: { totalTokens: 150 } });
  });
});

describe('attachments and shortcuts state', () => {
  it('keeps the display caption while sending the inlined attachment text', () => {
    const state = apply(base(), {
      type: 'message/send',
      sessionId: 's1',
      text: 'Attached notes.md',
      content: 'Attached notes.md\n\n[file: notes.md]\n```text\nhi\n```',
      attachments: [{ id: 'a1', name: 'notes.md', size: 2, mime: 'text/markdown', text: 'hi' }],
      requestId: 'req-1',
      rowId: 'u1',
      now: T0 + 10,
    });
    const row = state.sessions.s1.rows[0];
    expect(row).toMatchObject({ kind: 'user', text: 'Attached notes.md' });
    if (row.kind === 'user') {
      expect(row.outgoing).toContain('[file: notes.md]');
      expect(row.attachments?.[0].name).toBe('notes.md');
    }
  });

  it('stores a custom shortcut and resets to defaults', () => {
    let state = apply(base(), { type: 'shortcut/set', id: 'palette', binding: 'mod+shift+p' });
    expect(state.shortcuts.palette).toBe('mod+shift+p');
    state = apply(state, { type: 'shortcuts/reset' });
    expect(state.shortcuts).toEqual({});
  });
});
