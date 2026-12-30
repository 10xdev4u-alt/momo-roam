import { useSyncExternalStore } from 'react';
import { createInitialState, type AppState } from './types';
import { reducer, type Action } from './reducers';
import { STORAGE_KEY, deserialize, serialize } from './persistence';

export interface AppStore {
  getState(): AppState;
  dispatch(action: Action): void;
  subscribe(listener: () => void): () => void;
  replace(next: AppState): void;
}

export interface StoreOptions {
  initial?: AppState;
  persist?: (state: AppState) => void;
}

export function createAppStore(options: StoreOptions = {}): AppStore {
  let state = options.initial ?? createInitialState();
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of [...listeners]) listener();
  };
  return {
    getState: () => state,
    dispatch(action: Action) {
      const next = reducer(state, action);
      if (next === state) return;
      state = next;
      options.persist?.(state);
      emit();
    },
    replace(next: AppState) {
      state = next;
      options.persist?.(state);
      emit();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function saveState(state: AppState, storage?: Storage): void {
  try {
    (storage ?? window.localStorage).setItem(STORAGE_KEY, JSON.stringify(serialize(state)));
  } catch {
    /* storage full or blocked: keep going with in-memory state */
  }
}

export function loadInitialState(storage?: Storage): AppState {
  try {
    const target = storage ?? window.localStorage;
    const raw = target.getItem(STORAGE_KEY);
    if (!raw) return createInitialState();
    return deserialize(JSON.parse(raw)) ?? createInitialState();
  } catch {
    return createInitialState();
  }
}

export const store: AppStore = createAppStore({
  initial: typeof window === 'undefined' ? createInitialState() : loadInitialState(),
  persist: (state) => saveState(state),
});

export function useAppState<T>(selector: (state: AppState) => T): T {
  return useSyncExternalStore(
    store.subscribe,
    () => selector(store.getState()),
    () => selector(store.getState()),
  );
}

export function newId(prefix: string): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().split('-')[0]
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}-${random}`;
}
