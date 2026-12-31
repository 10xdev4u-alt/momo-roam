import type { ShortcutMap } from '../store/types';

export type ShortcutId = 'palette' | 'settings' | 'new-session' | 'focus-composer' | 'toggle-theme';

export interface ShortcutDef {
  id: ShortcutId;
  label: string;
  group: string;
  defaultBinding: string;
}

export const SHORTCUT_DEFS: ShortcutDef[] = [
  { id: 'palette', label: 'Command palette', group: 'App', defaultBinding: 'mod+k' },
  { id: 'settings', label: 'Open settings', group: 'App', defaultBinding: 'mod+,' },
  { id: 'new-session', label: 'New session', group: 'Session', defaultBinding: 'mod+shift+o' },
  { id: 'focus-composer', label: 'Focus message box', group: 'Session', defaultBinding: 'mod+shift+f' },
  { id: 'toggle-theme', label: 'Toggle light/dark', group: 'Appearance', defaultBinding: 'mod+shift+l' },
];

export interface KeyEventLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

const NAMED_KEYS = new Set([
  'enter', 'escape', 'tab', 'space', 'backspace', 'delete', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright',
  'home', 'end', 'pageup', 'pagedown', 'insert',
]);

function isLetter(key: string): boolean {
  return key.length === 1 && /[a-z]/i.test(key);
}

/**
 * Turn a keydown into a canonical binding such as `mod+shift+o` or `mod+,`.
 * Returns null for modifier-only presses and bare typing so recording always
 * yields a usable shortcut.
 */
export function bindingFromEvent(event: KeyEventLike): string | null {
  if (!event.key) return null;
  if (['Meta', 'Control', 'Alt', 'Shift', 'OS', 'CapsLock'].includes(event.key)) return null;
  const mod = event.metaKey || event.ctrlKey;
  const alt = event.altKey;
  let key: string;
  let shift: boolean;
  if (event.key === ' ') {
    key = 'space';
    shift = event.shiftKey;
  } else if (isLetter(event.key)) {
    key = event.key.toLowerCase();
    shift = event.shiftKey;
  } else if (event.key.length === 1) {
    key = event.key.toLowerCase();
    shift = false; // shifted punctuation already arrives as its own character
  } else {
    key = event.key.toLowerCase();
    shift = event.shiftKey;
  }
  if (!NAMED_KEYS.has(key) && key.length > 1 && !/^f\d{1,2}$/.test(key)) return null;
  const hasModifier = mod || alt || /^f\d{1,2}$/.test(key);
  if (!hasModifier) return null;
  const parts: string[] = [];
  if (mod) parts.push('mod');
  if (alt) parts.push('alt');
  if (shift) parts.push('shift');
  parts.push(key);
  return parts.join('+');
}

export function effectiveShortcuts(map: ShortcutMap): Record<ShortcutId, string> {
  const result = {} as Record<ShortcutId, string>;
  for (const def of SHORTCUT_DEFS) {
    const custom = map[def.id];
    result[def.id] = typeof custom === 'string' && custom.length > 0 ? custom : def.defaultBinding;
  }
  return result;
}

export function matchShortcut(event: KeyEventLike, bindings: Record<ShortcutId, string>): ShortcutId | null {
  const binding = bindingFromEvent(event);
  if (!binding) return null;
  for (const def of SHORTCUT_DEFS) {
    if (bindings[def.id] === binding) return def.id;
  }
  return null;
}

function keyLabel(key: string): string {
  if (key.length === 1) return key.toUpperCase();
  if (key === 'space') return 'Space';
  if (/^f\d{1,2}$/.test(key)) return key.toUpperCase();
  return `${key[0].toUpperCase()}${key.slice(1)}`;
}

/** Render a binding as keycap labels, e.g. `mod+shift+o` → ["⌘", "⇧", "O"] or ["Ctrl", "Shift", "O"]. */
export function bindingKeycaps(binding: string, mac: boolean): string[] {
  return binding.split('+').map((part) => {
    if (part === 'mod') return mac ? '⌘' : 'Ctrl';
    if (part === 'alt') return mac ? '⌥' : 'Alt';
    if (part === 'shift') return mac ? '⇧' : 'Shift';
    return keyLabel(part);
  });
}

export function formatBinding(binding: string, mac: boolean): string {
  return bindingKeycaps(binding, mac).join(mac ? '' : '+');
}

/** Find another shortcut already using `binding`, so the editor can refuse duplicates. */
export function conflictingShortcut(
  id: ShortcutId,
  binding: string,
  bindings: Record<ShortcutId, string>,
): ShortcutId | null {
  for (const def of SHORTCUT_DEFS) {
    if (def.id !== id && bindings[def.id] === binding) return def.id;
  }
  return null;
}
