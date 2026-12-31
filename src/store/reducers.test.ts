import { describe, expect, it } from 'vitest';
import { reducer, type Action } from './reducers';
import { createInitialState, type AnswerRow, type AppState, type Row, type UserRow } from './types';
import { deserialize, serialize } from './persistence';

const T0 = 1_700_000_000_000;

function rowText(row: Row): string | undefined {
  return row.kind === 'user' || row.kind === 'answer' ? row.text : undefined;
}

function base(): AppState {
  let state = createInitialState();
  state = reducer(state, { type: 'endpoint/set', endpoint: 'ws://127.0.0.1:32123/ws-test', pairingCode: '' });
  state = reducer(state, { type: 'session/create', id: 's1', now: T0 });
  return state;
}

function apply(state: AppState, ...actions: Action[]): AppState {
  return actions.reduce((acc, action) => reducer(acc, action), state);
}

function send(text: string, requestId = 'req-1', rowId = 'u1'): Action {
  return { type: 'message/send', sessionId: 's1', text, requestId, rowId, now: T0 + 10 };
}

function session(state: AppState) {
  return state.sessions.s1;
}

function answers(state: AppState): AnswerRow[] {
  return session(state).rows.filter((row): row is AnswerRow => row.kind === 'answer');
}

function users(state: AppState): UserRow[] {
  return session(state).rows.filter((row): row is UserRow => row.kind === 'user');
}

describe('optimistic send', () => {
  it('adds the user row immediately as sending and clears the draft', () => {
    let state = reducer(base(), { type: 'session/draft', sessionId: 's1', text: 'draft text' });
    state = reducer(state, send('Hello Momo'));
    const [row] = users(state);
    expect(row).toMatchObject({ kind: 'user', text: 'Hello Momo', status: 'sending', requestId: 'req-1' });
    expect(session(state).pendingRequestId).toBe('req-1');
    expect(state.drafts.s1).toBe('');
    expect(session(state).updatedAt).toBe(T0 + 10);
  });

  it('derives the session title from the first message only', () => {
    let state = reducer(base(), send('  First   question about streaming\nsecond line', 'req-1', 'u1'));
    expect(session(state).title).toBe('First question about streaming');
    state = reducer(state, send('another one', 'req-2', 'u2'));
    expect(session(state).title).toBe('First question about streaming');
  });

  it('ignores an empty message', () => {
    const state = reducer(base(), send('   '));
    expect(session(state).rows).toHaveLength(0);
  });
});

describe('chunk accumulation', () => {
  it('appends each delta to one open answer row and marks the user row sent', () => {
    let state = apply(
      base(),
      send('Hi'),
      { type: 'message/chunk', sessionId: 's1', delta: 'Hel', now: T0 + 20 },
      { type: 'message/chunk', sessionId: 's1', delta: 'lo, ', now: T0 + 30 },
      { type: 'message/chunk', sessionId: 's1', delta: 'world', now: T0 + 40 },
    );

    expect(answers(state)).toHaveLength(1);
    expect(answers(state)[0]).toMatchObject({ text: 'Hello, world', status: 'streaming' });
    expect(session(state).streaming).toBe(true);
    expect(users(state)[0].status).toBe('sent');
  });
});

describe('final replacement', () => {
  it('replaces the accumulated text with assistant_final and closes the stream', () => {
    let state = apply(
      base(),
      send('Hi'),
      { type: 'message/chunk', sessionId: 's1', delta: 'Hel', now: T0 + 20 },
      { type: 'message/chunk', sessionId: 's1', delta: 'lo', now: T0 + 30 },
      { type: 'message/final', sessionId: 's1', text: 'Hello, world!', now: T0 + 40 },
    );

    expect(answers(state)).toHaveLength(1);
    expect(answers(state)[0]).toMatchObject({ text: 'Hello, world!', status: 'done' });
    expect(session(state).streaming).toBe(false);
    expect(session(state).pendingRequestId).toBeUndefined();
    expect(users(state)[0].status).toBe('sent');
  });

  it('keeps the streamed text when the final is empty', () => {
    const state = apply(
      base(),
      send('Hi'),
      { type: 'message/chunk', sessionId: 's1', delta: 'partial', now: T0 + 20 },
      { type: 'message/final', sessionId: 's1', text: '', now: T0 + 30 },
    );
    expect(answers(state)[0]).toMatchObject({ text: 'partial', status: 'done' });
  });

  it('creates the answer row when assistant_final arrives with no chunks (live gateway behaviour)', () => {
    const state = apply(
      base(),
      send('Hi'),
      { type: 'message/final', sessionId: 's1', text: 'answered without chunks', now: T0 + 30 },
    );
    expect(answers(state)).toHaveLength(1);
    expect(answers(state)[0]).toMatchObject({ text: 'answered without chunks', status: 'done' });
    expect(session(state).streaming).toBe(false);
  });

  it('keeps a second exchange as separate answer rows', () => {
    let state = apply(
      base(),
      send('one', 'req-1', 'u1'),
      { type: 'message/chunk', sessionId: 's1', delta: 'A', now: T0 + 20 },
      { type: 'message/final', sessionId: 's1', text: 'A', now: T0 + 30 },
      send('two', 'req-2', 'u2'),
      { type: 'message/chunk', sessionId: 's1', delta: 'B', now: T0 + 50 },
      { type: 'message/final', sessionId: 's1', text: 'B', now: T0 + 60 },
    );
    expect(answers(state).map((row) => row.text)).toEqual(['A', 'B']);
    expect(answers(state).map((row) => row.status)).toEqual(['done', 'done']);
    expect(answers(state)[0].id).not.toBe(answers(state)[1].id);
    state = reducer(state, { type: 'message/chunk', sessionId: 's1', delta: 'C', now: T0 + 70 });
    expect(answers(state).map((row) => row.text)).toEqual(['A', 'B', 'C']);
  });
});

describe('refusal and retry', () => {
  it('marks the pending user row failed on a request-scoped error and allows retry', () => {
    let state = apply(base(), send('will fail', 'req-1', 'u1'));
    state = reducer(state, {
      type: 'message/refused',
      sessionId: 's1',
      requestId: 'req-1',
      error: 'content is required',
      now: T0 + 20,
    });

    const [failed] = users(state);
    expect(failed).toMatchObject({ status: 'failed', error: 'content is required' });
    expect(session(state).pendingRequestId).toBeUndefined();
    expect(session(state).rows).toHaveLength(1);

    state = reducer(state, {
      type: 'message/retry',
      sessionId: 's1',
      rowId: 'u1',
      requestId: 'req-2',
      now: T0 + 30,
    });
    expect(users(state)).toHaveLength(1);
    expect(users(state)[0]).toMatchObject({ status: 'sending', requestId: 'req-2', error: undefined });
    expect(session(state).pendingRequestId).toBe('req-2');

    state = apply(
      state,
      { type: 'message/chunk', sessionId: 's1', delta: 'ok', now: T0 + 40 },
      { type: 'message/final', sessionId: 's1', text: 'ok', now: T0 + 50 },
    );
    expect(users(state)[0].status).toBe('sent');
    expect(answers(state)[0]).toMatchObject({ text: 'ok', status: 'done' });
  });

  it('leaves no pending send when refused without a matching request id', () => {
    let state = apply(base(), send('will fail', 'req-1', 'u1'));
    state = reducer(state, {
      type: 'message/refused',
      sessionId: 's1',
      requestId: 'req-unknown',
      error: 'stray error',
      now: T0 + 20,
    });
    expect(users(state)[0].status).toBe('sending');
    expect(session(state).connectionError).toBe('stray error');
  });
});

describe('stop and interruption', () => {
  it('marks a stopped answer cancelled when the final arrives after /stop', () => {
    const state = apply(
      base(),
      send('long one'),
      { type: 'message/chunk', sessionId: 's1', delta: 'partial ', now: T0 + 20 },
      { type: 'message/stopSent', sessionId: 's1', now: T0 + 30 },
      { type: 'message/final', sessionId: 's1', text: 'partial answer', now: T0 + 40 },
    );
    expect(answers(state)[0]).toMatchObject({ text: 'partial answer', status: 'cancelled' });
    expect(session(state).streaming).toBe(false);
    expect(session(state).stopping).toBe(false);
  });

  it('settles a stopped answer when no final ever arrives', () => {
    const state = apply(
      base(),
      send('long one'),
      { type: 'message/chunk', sessionId: 's1', delta: 'partial', now: T0 + 20 },
      { type: 'message/stopSent', sessionId: 's1', now: T0 + 30 },
      { type: 'message/stopSettled', sessionId: 's1', now: T0 + 1500 },
    );
    expect(answers(state)[0]).toMatchObject({ text: 'partial', status: 'cancelled' });
    expect(session(state).streaming).toBe(false);
    expect(session(state).pendingRequestId).toBeUndefined();
  });

  it('marks an open answer interrupted when the socket drops mid-stream', () => {
    const state = apply(
      base(),
      send('hi'),
      { type: 'message/chunk', sessionId: 's1', delta: 'half', now: T0 + 20 },
      { type: 'message/interrupted', sessionId: 's1', error: 'Connection lost', now: T0 + 30 },
    );
    expect(answers(state)[0]).toMatchObject({ status: 'interrupted', text: 'half' });
    expect(users(state)[0].status).toBe('sent');
    expect(session(state).streaming).toBe(false);
  });

  it('fails the pending user row when the socket drops before any answer', () => {
    const state = apply(
      base(),
      send('hi'),
      { type: 'message/interrupted', sessionId: 's1', error: 'Connection lost', now: T0 + 30 },
    );
    expect(users(state)[0]).toMatchObject({ status: 'failed', error: 'Connection lost' });
    expect(answers(state)).toHaveLength(0);
  });
});

describe('sessions and persistence', () => {
  it('tracks connection per session and validates the endpoint on first connect', () => {
    let state = reducer(base(), {
      type: 'session/connection',
      sessionId: 's1',
      connection: 'connected',
    });
    expect(session(state).connection).toBe('connected');
    expect(state.endpointValidated).toBe(true);
    state = reducer(state, { type: 'session/connection', sessionId: 's1', connection: 'error', error: 'refused' });
    expect(session(state).connectionError).toBe('refused');
  });

  it('deletes a session and picks a new active one', () => {
    let state = apply(
      base(),
      { type: 'session/create', id: 's2', now: T0 + 5 },
      { type: 'session/delete', id: 's2' },
    );
    expect(state.sessionOrder).toEqual(['s1']);
    expect(state.activeSessionId).toBe('s1');

    state = reducer(state, { type: 'session/delete', id: 's1' });
    expect(state.sessionOrder).toEqual([]);
    expect(state.activeSessionId).toBeNull();
  });

  it('persists endpoint, titles, theme and drafts but never messages', () => {
    let state = apply(
      base(),
      send('remember my title'),
      { type: 'message/chunk', sessionId: 's1', delta: 'answer text', now: T0 + 20 },
      { type: 'theme/set', theme: 'dark' },
      { type: 'session/draft', sessionId: 's1', text: 'half typed' },
    );
    const persisted = serialize(state);
    expect(persisted.endpoint).toBe('ws://127.0.0.1:32123/ws-test');
    expect(persisted.sessions).toEqual([
      { id: 's1', title: 'remember my title', createdAt: T0, updatedAt: T0 + 20 },
    ]);
    expect(persisted.drafts).toEqual({ s1: 'half typed' });

    const restored = deserialize(JSON.parse(JSON.stringify(persisted)));
    expect(restored).not.toBeNull();
    expect(restored!.sessions.s1.title).toBe('remember my title');
    expect(restored!.sessions.s1.rows).toEqual([]);
    expect(restored!.endpointValidated).toBe(true);
    expect(restored!.theme).toBe('dark');
    expect(restored!.drafts.s1).toBe('half typed');
  });

  it('ignores malformed persisted state', () => {
    expect(deserialize(null)).toBeNull();
    expect(deserialize({ v: 2 })).toBeNull();
    const restored = deserialize({
      v: 1,
      endpoint: '',
      sessions: [{ id: 'a', title: 'A' }, { bad: true }, { id: 'a', title: 'dup' }],
      activeSessionId: 'missing',
      theme: 'neon',
      drafts: { a: 'kept', missing: 'dropped' },
    });
    expect(restored).not.toBeNull();
    expect(restored!.sessionOrder).toEqual(['a']);
    expect(restored!.activeSessionId).toBe('a');
    expect(restored!.theme).toBe('system');
    expect(restored!.drafts).toEqual({ a: 'kept' });
  });
});

describe('history shim state', () => {
  const serverSession = {
    sessionId: 'agent:main:web:direct:s-abc',
    uiSessionId: 's-abc',
    messageCount: 2,
    firstMessageAt: '2026-12-31 04:43:31',
    lastMessageAt: '2026-12-31 04:43:31',
  };

  it('stores the shim URL, server sessions and model summary', () => {
    let state = reducer(base(), { type: 'shim/url-set', url: 'http://127.0.0.1:32124' });
    expect(state.shimUrl).toBe('http://127.0.0.1:32124');
    expect(state.shimStatus).toBe('loading');
    state = apply(
      state,
      { type: 'shim/sessions', sessions: [serverSession] },
      {
        type: 'shim/models',
        summary: {
          defaultProvider: 'custom:http://127.0.0.1:8686/v1',
          defaultModel: 'custom:http://127.0.0.1:8686/v1/upstage/solar-mini-4-5:free',
          providers: [{ name: 'custom:http://127.0.0.1:8686/v1', hasKey: true }],
        },
      },
      { type: 'shim/status', status: 'ready' },
    );
    expect(state.serverSessions).toEqual([serverSession]);
    expect(state.models?.providers[0]).toEqual({ name: 'custom:http://127.0.0.1:8686/v1', hasKey: true });
    expect(state.shimStatus).toBe('ready');

    state = reducer(state, { type: 'shim/url-set', url: '' });
    expect(state.shimUrl).toBe('');
    expect(state.shimStatus).toBe('off');
    expect(state.serverSessions).toEqual([]);
    expect(state.models).toBeNull();
  });

  it('opens a server session and rebuilds the transcript from replayed messages', () => {
    let state = reducer(base(), {
      type: 'history/open',
      uiSessionId: 's-abc',
      harnessSessionId: serverSession.sessionId,
      now: T0 + 100,
    });
    expect(state.activeSessionId).toBe('s-abc');
    expect(state.sessions['s-abc']).toMatchObject({
      origin: 'history',
      harnessSessionId: 'agent:main:web:direct:s-abc',
      historyStatus: 'loading',
    });
    expect(state.sessionOrder[0]).toBe('s-abc');

    state = reducer(state, {
      type: 'history/loaded',
      sessionId: 's-abc',
      messages: [
        { role: 'user', content: 'One sentence: what model are you running on?', createdAt: '2026-12-31 04:43:31' },
        { role: 'assistant', content: 'Solar Mini 4.5.', createdAt: '2026-12-31 04:43:32' },
        { role: 'user', content: '   ', createdAt: '2026-12-31 04:43:33' },
      ],
      now: T0 + 200,
    });
    const loaded = state.sessions['s-abc'];
    expect(loaded.historyStatus).toBe('ready');
    expect(loaded.title).toBe('One sentence: what model are you running on?');
    expect(loaded.rows.map((row) => row.kind)).toEqual(['user', 'answer']);
    expect(loaded.rows.map((row) => rowText(row))).toEqual([
      'One sentence: what model are you running on?',
      'Solar Mini 4.5.',
    ]);
    expect(loaded.rows[0].kind === 'user' && loaded.rows[0].status).toBe('sent');
    expect(loaded.rows[1].kind === 'answer' && loaded.rows[1].status).toBe('done');
    expect(loaded.updatedAt).toBe(Date.parse('2026-12-31T04:43:32'));
  });

  it('reuses an existing session when reopening its server history', () => {
    let state = apply(
      base(),
      { type: 'history/open', uiSessionId: 's-abc', harnessSessionId: serverSession.sessionId, now: T0 },
      {
        type: 'history/loaded',
        sessionId: 's-abc',
        messages: [{ role: 'user', content: 'First', createdAt: null }],
        now: T0 + 10,
      },
      { type: 'session/select', id: 's1' },
      { type: 'history/open', uiSessionId: 's-abc', harnessSessionId: serverSession.sessionId, now: T0 + 20 },
    );
    expect(state.activeSessionId).toBe('s-abc');
    expect(state.sessionOrder.filter((id) => id === 's-abc')).toHaveLength(1);
    expect(state.sessions['s-abc'].rows).toHaveLength(1);
    expect(state.sessions['s-abc'].historyStatus).toBe('loading');
  });

  it('records a history load failure and lets a retry clear it', () => {
    let state = apply(
      base(),
      { type: 'history/open', uiSessionId: 's-abc', harnessSessionId: serverSession.sessionId, now: T0 },
      { type: 'history/failed', sessionId: 's-abc', error: 'momo CLI unavailable', now: T0 + 10 },
    );
    expect(state.sessions['s-abc'].historyStatus).toBe('error');
    expect(state.sessions['s-abc'].historyError).toBe('momo CLI unavailable');
    state = reducer(state, {
      type: 'history/loaded',
      sessionId: 's-abc',
      messages: [{ role: 'assistant', content: 'Recovered', createdAt: null }],
      now: T0 + 20,
    });
    expect(state.sessions['s-abc'].historyStatus).toBe('ready');
    expect(state.sessions['s-abc'].historyError).toBeUndefined();
    expect(state.sessions['s-abc'].rows).toHaveLength(1);
  });

  it('persists replayed history rows and the shim URL, but not live messages', () => {
    let state = apply(
      base(),
      { type: 'shim/url-set', url: 'http://127.0.0.1:32124' },
      { type: 'history/open', uiSessionId: 's-abc', harnessSessionId: serverSession.sessionId, now: T0 },
      {
        type: 'history/loaded',
        sessionId: 's-abc',
        messages: [
          { role: 'user', content: 'Replayed question', createdAt: '2026-12-31 04:43:31' },
          { role: 'assistant', content: 'Replayed answer', createdAt: '2026-12-31 04:43:32' },
        ],
        now: T0 + 10,
      },
      { type: 'message/send', sessionId: 's1', text: 'live only', requestId: 'r1', rowId: 'u1', now: T0 + 20 },
    );
    const persisted = serialize(state);
    expect(persisted.shimUrl).toBe('http://127.0.0.1:32124');
    expect(persisted.sessions.find((s) => s.id === 's1')?.rows).toBeUndefined();
    const historyEntry = persisted.sessions.find((s) => s.id === 's-abc');
    expect(historyEntry).toMatchObject({
      origin: 'history',
      harnessSessionId: 'agent:main:web:direct:s-abc',
    });
    expect(historyEntry?.rows).toHaveLength(2);

    const restored = deserialize(JSON.parse(JSON.stringify(persisted)));
    expect(restored).not.toBeNull();
    expect(restored!.shimUrl).toBe('http://127.0.0.1:32124');
    expect(restored!.shimStatus).toBe('loading');
    expect(restored!.sessions['s-abc'].origin).toBe('history');
    expect(restored!.sessions['s-abc'].harnessSessionId).toBe('agent:main:web:direct:s-abc');
    expect(restored!.sessions['s-abc'].historyStatus).toBe('ready');
    expect(restored!.sessions['s-abc'].rows.map((row) => rowText(row))).toEqual([
      'Replayed question',
      'Replayed answer',
    ]);
    expect(restored!.sessions.s1.rows).toEqual([]);
  });
});
