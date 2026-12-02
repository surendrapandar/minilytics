import { useSyncExternalStore } from 'react';
import { loadPref, savePref } from './prefs';

export type Theme = 'light' | 'dark';
/** What the person picked. "system" follows the device setting, and changes with it. */
export type ThemePref = Theme | 'system';

const media = window.matchMedia('(prefers-color-scheme: dark)');
const saved = loadPref<string | null>('ml_theme', null);
let pref: ThemePref = saved === 'light' || saved === 'dark' ? saved : 'system';
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
media.addEventListener('change', emit);

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
const current = (): Theme => (pref === 'system' ? (media.matches ? 'dark' : 'light') : pref);

export function setTheme(next: ThemePref) {
  pref = next;
  savePref('ml_theme', next);
  emit();
}

/** The theme in effect (the system's when that's the choice), shared by every component that reads it. */
export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, current);
}

/** The choice itself: light, dark or system. */
export function useThemePref(): ThemePref {
  return useSyncExternalStore(subscribe, () => pref);
}
