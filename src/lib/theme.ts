import type { ThemePref } from '../store/types';

export function applyTheme(theme: ThemePref): void {
  const root = document.documentElement;
  if (theme === 'system') delete root.dataset.colorScheme;
  else root.dataset.colorScheme = theme;
}

export function resolvedTheme(theme: ThemePref): 'light' | 'dark' {
  if (theme !== 'system') return theme;
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) return 'dark';
  return 'light';
}

export function toggledTheme(theme: ThemePref): ThemePref {
  return resolvedTheme(theme) === 'dark' ? 'light' : 'dark';
}

export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /mac/i.test(navigator.platform || navigator.userAgent);
}
