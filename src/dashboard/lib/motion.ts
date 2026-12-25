import { useEffect, useState, useSyncExternalStore } from 'react';
import { loadPref, savePref } from './prefs';

// Dashboard motion: charts that draw in, numbers that count up, bars that grow, cards and modals that ease in.
// On by default unless the OS asks for reduced motion; setMotion() switches it per browser (a stored choice wins).
const KEY = 'ml_motion';
const osReduced = typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
let enabled = loadPref<boolean | null>(KEY, null) ?? !osReduced;
const listeners = new Set<() => void>();

// Entrances (numbers counting up, charts drawing, bars growing, cards rising) are for opening the app only. After that,
// moving between pages, periods and filters shows the numbers as soon as they are known.
const ENTRANCE_MS = 220;
let entering = true;
let ending = false;

/** Called when something plays its entrance: the rest of the first screen has a moment to join in, then it's over. */
function endEntranceSoon() {
  if (ending) return;
  ending = true;
  setTimeout(() => {
    entering = false;
    apply();
  }, ENTRANCE_MS * 3);
}

/** The CSS animations (styles.css) only run under html.ml-motion, and the entrances under html.ml-enter. */
function apply() {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('ml-motion', enabled);
  document.documentElement.classList.toggle('ml-enter', enabled && entering);
}
apply();

export function setMotion(on: boolean) {
  enabled = on;
  savePref(KEY, on);
  apply();
  listeners.forEach((l) => l());
}

export function useMotion() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => enabled,
    () => false,
  );
}

/** Recharts props: on opening the app the area/line draws left to right and the bars grow from the axis. */
export function useChartAnim() {
  const on = useMotion() && entering;
  useEffect(() => {
    if (on) endEntranceSoon();
  }, [on]);
  const props = { isAnimationActive: on, animationDuration: ENTRANCE_MS, animationEasing: 'ease-out' } as const;
  return { line: props, bar: props };
}

/** Counts up from 0 to the first value when the app opens; every later value shows straight away. */
export function useCountUp(target: number) {
  const [counting, setCounting] = useState(useMotion() && entering && Number.isFinite(target));
  const [value, setValue] = useState(0);
  useEffect(() => {
    if (!counting) return;
    endEntranceSoon();
    const start = performance.now();
    let raf = requestAnimationFrame(function tick(now) {
      const k = Math.min(1, Math.max(0, now - start) / ENTRANCE_MS);
      setValue(target * (1 - (1 - k) ** 3));
      if (k < 1) raf = requestAnimationFrame(tick);
      else setCounting(false);
    });
    return () => cancelAnimationFrame(raf);
  }, [target, counting]);
  return counting ? value : target;
}
