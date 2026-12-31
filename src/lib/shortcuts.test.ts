import { describe, expect, it } from 'vitest';
import {
  SHORTCUT_DEFS,
  bindingFromEvent,
  bindingKeycaps,
  conflictingShortcut,
  effectiveShortcuts,
  formatBinding,
  matchShortcut,
  type KeyEventLike,
} from './shortcuts';

function key(key: string, mods: Partial<KeyEventLike> = {}): KeyEventLike {
  return { key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods };
}

describe('bindingFromEvent', () => {
  it('captures mod+key, shift combos and punctuation', () => {
    expect(bindingFromEvent(key('k', { ctrlKey: true }))).toBe('mod+k');
    expect(bindingFromEvent(key('K', { metaKey: true, shiftKey: true }))).toBe('mod+shift+k');
    expect(bindingFromEvent(key(',', { ctrlKey: true }))).toBe('mod+,');
    expect(bindingFromEvent(key('O', { ctrlKey: true, shiftKey: true }))).toBe('mod+shift+o');
    expect(bindingFromEvent(key('Enter', { altKey: true, shiftKey: true }))).toBe('alt+shift+enter');
  });

  it('ignores modifier-only presses and bare typing', () => {
    expect(bindingFromEvent(key('Control', { ctrlKey: true }))).toBeNull();
    expect(bindingFromEvent(key('a'))).toBeNull();
    expect(bindingFromEvent(key(' '))).toBeNull();
    expect(bindingFromEvent(key('F2'))).toBe('f2');
  });
});

describe('matching and conflicts', () => {
  it('matches the default shortcut map', () => {
    const bindings = effectiveShortcuts({});
    expect(matchShortcut(key('k', { metaKey: true }), bindings)).toBe('palette');
    expect(matchShortcut(key(',', { ctrlKey: true }), bindings)).toBe('settings');
    expect(matchShortcut(key('O', { ctrlKey: true, shiftKey: true }), bindings)).toBe('new-session');
    expect(matchShortcut(key('x', { ctrlKey: true }), bindings)).toBeNull();
  });

  it('honours a rebound shortcut', () => {
    const bindings = effectiveShortcuts({ palette: 'mod+shift+p' });
    expect(matchShortcut(key('P', { ctrlKey: true, shiftKey: true }), bindings)).toBe('palette');
    expect(matchShortcut(key('k', { ctrlKey: true }), bindings)).toBeNull();
  });

  it('reports the shortcut already using a binding', () => {
    const bindings = effectiveShortcuts({});
    expect(conflictingShortcut('settings', 'mod+k', bindings)).toBe('palette');
    expect(conflictingShortcut('settings', 'mod+shift+p', bindings)).toBeNull();
  });

  it('covers every shortcut with a default binding', () => {
    const bindings = effectiveShortcuts({});
    for (const def of SHORTCUT_DEFS) expect(bindings[def.id]).toBe(def.defaultBinding);
  });
});

describe('formatting', () => {
  it('renders platform-specific keycaps', () => {
    expect(bindingKeycaps('mod+shift+o', true)).toEqual(['⌘', '⇧', 'O']);
    expect(bindingKeycaps('mod+shift+o', false)).toEqual(['Ctrl', 'Shift', 'O']);
    expect(formatBinding('mod+k', true)).toBe('⌘K');
    expect(formatBinding('mod+k', false)).toBe('Ctrl+K');
    expect(formatBinding('mod+,', true)).toBe('⌘,');
  });
});
