import { useEffect, useState } from 'react';
import { store, useAppState } from '../store/store';
import { isMacPlatform } from '../lib/theme';
import {
  SHORTCUT_DEFS,
  bindingFromEvent,
  bindingKeycaps,
  conflictingShortcut,
  effectiveShortcuts,
  formatBinding,
  type ShortcutId,
} from '../lib/shortcuts';

/** Rebind the app shortcuts in place; recordings are stored in localStorage. */
export function ShortcutEditor() {
  const custom = useAppState((s) => s.shortcuts);
  const bindings = effectiveShortcuts(custom);
  const mac = isMacPlatform();
  const [recording, setRecording] = useState<ShortcutId | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!recording) return;
    const onKey = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey) {
        setRecording(null);
        setError(null);
        return;
      }
      const binding = bindingFromEvent(event);
      if (!binding) return;
      const conflict = conflictingShortcut(recording, binding, bindings);
      if (conflict) {
        const label = SHORTCUT_DEFS.find((def) => def.id === conflict)?.label ?? conflict;
        setError(`${label} already uses ${formatBinding(binding, mac)}`);
        return;
      }
      store.dispatch({ type: 'shortcut/set', id: recording, binding });
      setRecording(null);
      setError(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [recording, bindings, mac]);

  const hasCustom = Object.keys(custom).some((id) => custom[id]);

  return (
    <div className="shortcut-editor" data-testid="shortcut-editor">
      <ul className="shortcut-list">
        {SHORTCUT_DEFS.map((def) => {
          const active = recording === def.id;
          return (
            <li key={def.id} className="shortcut-row" data-testid={`shortcut-row-${def.id}`}>
              <span className="shortcut-label">{def.label}</span>
              <button
                type="button"
                className="shortcut-key"
                data-testid={`shortcut-${def.id}`}
                data-recording={active || undefined}
                aria-label={`${def.label} shortcut: ${formatBinding(bindings[def.id], mac)}. Click to change.`}
                onClick={() => {
                  setError(null);
                  setRecording(active ? null : def.id);
                }}
              >
                {active ? (
                  <span className="shortcut-recording">Press keys…</span>
                ) : (
                  bindingKeycaps(bindings[def.id], mac).map((cap, index) => (
                    <kbd key={index} className="keycap">
                      {cap}
                    </kbd>
                  ))
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {recording && (
        <p className="sheet-copy shortcut-hint" data-testid="shortcut-recording-hint">
          Recording <strong>{SHORTCUT_DEFS.find((def) => def.id === recording)?.label}</strong> — press a key
          combination with {mac ? '⌘' : 'Ctrl'} or Alt, or Esc to cancel.
        </p>
      )}
      {error && (
        <p className="sheet-copy sheet-error" role="alert" data-testid="shortcut-error">
          {error}
        </p>
      )}
      {hasCustom && (
        <div className="sheet-actions">
          <button
            type="button"
            className="link-button"
            data-testid="shortcuts-reset"
            onClick={() => {
              store.dispatch({ type: 'shortcuts/reset' });
              setError(null);
            }}
          >
            Reset to defaults
          </button>
        </div>
      )}
    </div>
  );
}
