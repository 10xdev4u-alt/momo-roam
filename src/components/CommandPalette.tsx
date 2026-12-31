import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { store, useAppState } from '../store/store';
import { createNewSession } from '../lib/actions';
import { openServerSession, refreshShimData } from '../lib/history';
import { isMacPlatform, toggledTheme } from '../lib/theme';
import { effectiveShortcuts, formatBinding } from '../lib/shortcuts';

interface Command {
  id: string;
  group: string;
  label: string;
  hint?: string;
  run: () => void;
}

function closePalette() {
  store.dispatch({ type: 'overlay/set', overlay: null });
}

export function CommandPalette() {
  const sessionOrder = useAppState((s) => s.sessionOrder);
  const sessions = useAppState((s) => s.sessions);
  const activeId = useAppState((s) => s.activeSessionId);
  const theme = useAppState((s) => s.theme);
  const shimUrl = useAppState((s) => s.shimUrl);
  const serverSessions = useAppState((s) => s.serverSessions);
  const shortcuts = useAppState((s) => s.shortcuts);
  const bindings = effectiveShortcuts(shortcuts);
  const mac = isMacPlatform();
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const commands = useMemo<Command[]>(() => {
    const switchCommands: Command[] = sessionOrder
      .filter((id) => sessions[id])
      .map((id) => ({
        id: `switch-${id}`,
        group: 'Switch session',
        label: sessions[id].title,
        hint: id === activeId ? 'current' : id,
        run: () => store.dispatch({ type: 'session/select', id }),
      }));

    const serverCommands: Command[] = shimUrl
      ? serverSessions
          .filter((info) => !sessions[info.uiSessionId])
          .map((info) => ({
            id: `server-${info.sessionId}`,
            group: 'On Momo',
            label: info.uiSessionId,
            hint: `${info.messageCount} msg`,
            run: () => {
              void openServerSession(info);
            },
          }))
      : [];

    return [
      {
        id: 'new-session',
        group: 'Session',
        label: 'New session',
        hint: formatBinding(bindings['new-session'], mac),
        run: () => {
          createNewSession();
        },
      },
      {
        id: 'copy-last',
        group: 'Session',
        label: 'Copy last answer',
        run: () => {
          const state = store.getState();
          const session = state.activeSessionId ? state.sessions[state.activeSessionId] : undefined;
          const lastAnswer = session
            ? [...session.rows].reverse().find((row) => row.kind === 'answer')
            : undefined;
          if (lastAnswer) void navigator.clipboard?.writeText(lastAnswer.text);
          closePalette();
        },
      },
      ...(shimUrl
        ? [
            {
              id: 'refresh-history',
              group: 'Session',
              label: 'Refresh history & models',
              hint: shimUrl,
              run: () => {
                void refreshShimData();
              },
            } satisfies Command,
          ]
        : []),
      ...switchCommands,
      ...serverCommands,
      {
        id: 'toggle-theme',
        group: 'Appearance',
        label: 'Toggle theme',
        hint: formatBinding(bindings['toggle-theme'], mac),
        run: () => {
          store.dispatch({ type: 'theme/set', theme: toggledTheme(store.getState().theme) });
        },
      },
      {
        id: 'settings',
        group: 'Appearance',
        label: 'Open settings',
        hint: formatBinding(bindings['settings'], mac),
        run: () => store.dispatch({ type: 'overlay/set', overlay: 'settings' }),
      },
    ];
  }, [sessionOrder, sessions, activeId, theme, shimUrl, serverSessions, bindings, mac]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter(
      (command) => command.label.toLowerCase().includes(q) || command.group.toLowerCase().includes(q),
    );
  }, [commands, query]);

  useEffect(() => {
    setIndex(0);
  }, [query]);

  useEffect(() => {
    const item = listRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    item?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  const runCommand = (command: Command | undefined) => {
    if (!command) return;
    command.run();
    if (command.id !== 'settings') closePalette();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closePalette();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      setIndex((i) => (filtered.length === 0 ? 0 : (i + 1) % filtered.length));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setIndex((i) => (filtered.length === 0 ? 0 : (i - 1 + filtered.length) % filtered.length));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      runCommand(filtered[Math.min(index, filtered.length - 1)]);
    }
  };

  let lastGroup = '';

  return (
    <div className="overlay" onClick={closePalette}>
      <div
        className="palette"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <input
          className="palette-input"
          data-testid="palette-input"
          type="text"
          placeholder="Type a command or session…"
          aria-label="Filter commands"
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <div className="palette-list" ref={listRef} role="listbox" aria-label="Commands">
          {filtered.length === 0 && <p className="palette-empty">No matching commands.</p>}
          {filtered.map((command, i) => {
            const showGroup = command.group !== lastGroup;
            lastGroup = command.group;
            return (
              <div key={command.id}>
                {showGroup && <div className="palette-group">{command.group}</div>}
                <button
                  type="button"
                  role="option"
                  aria-selected={i === index}
                  data-active={i === index || undefined}
                  data-testid="palette-item"
                  className="palette-item"
                  onMouseEnter={() => setIndex(i)}
                  onClick={() => runCommand(command)}
                >
                  <span className="palette-item-label">{command.label}</span>
                  {command.hint && <span className="palette-item-hint">{command.hint}</span>}
                </button>
              </div>
            );
          })}
        </div>
        <div className="palette-foot">
          <span>
            <kbd className="keycap">↑</kbd> <kbd className="keycap">↓</kbd> navigate
          </span>
          <span>
            <kbd className="keycap">Enter</kbd> run
          </span>
          <span>
            <kbd className="keycap">Esc</kbd> close
          </span>
        </div>
      </div>
    </div>
  );
}
