import { create } from 'zustand';
import { setSystemBars } from '../platform';

export const THEMES = ['dark', 'light', 'system'] as const;
export type Theme = (typeof THEMES)[number];

// index.html reads the same key before first paint.
const STORAGE_KEY = 'theme';
const prefersLight = window.matchMedia?.('(prefers-color-scheme: light)');

function storedTheme(): Theme {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return THEMES.find((theme) => theme === stored) ?? 'dark';
  } catch {
    return 'dark';
  }
}

function apply(theme: Theme) {
  const light = theme === 'light' || (theme === 'system' && !!prefersLight?.matches);
  const root = document.documentElement;
  if (light) root.dataset.theme = 'light';
  else delete root.dataset.theme;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', light ? '#fff' : '#000');
  setSystemBars(!light);
}

export const useTheme = create<{ theme: Theme }>(() => ({ theme: storedTheme() }));

export function setTheme(theme: Theme) {
  useTheme.setState({ theme });
  apply(theme);
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // Not remembered; still applied.
  }
}

apply(useTheme.getState().theme);
prefersLight?.addEventListener('change', () => apply(useTheme.getState().theme));
