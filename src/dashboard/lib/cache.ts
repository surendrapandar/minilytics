import { api } from './api';
import { rememberedMe } from './session';

/**
 * The last answer of every GET the dashboard made, so a page seen before shows its numbers at once and refreshes them
 * quietly. Kept in memory; the main numbers are also kept in this browser for a day, so opening the app is instant too.
 * Everything is dropped on logout, when another account signs in, and after any change made in the dashboard.
 */
export interface Entry {
  data: unknown;
  /** When it was fetched. */
  at: number;
}

/** An answer this recent isn't fetched again just because a component mounted (switching back and forth between tabs). */
export const FRESH_MS = 15_000;
const MAX_ENTRIES = 150;

const entries = new Map<string, Entry>();
const inFlight = new Map<string, Promise<unknown>>();
/** Bumped when the cache is dropped, so a request that was already on its way can't put old data back. */
let generation = 0;

export const peek = (key: string) => entries.get(key);

export const isFresh = (key: string, now = Date.now()) => {
  const e = entries.get(key);
  return !!e && now - e.at < FRESH_MS;
};

export function store(key: string, data: unknown, at = Date.now()) {
  entries.delete(key); // re-inserted last: the first entries are the ones to evict
  entries.set(key, { data, at });
  if (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value!);
  scheduleSave();
}

export interface FetchOptions<T> {
  /** Where the answer is kept, when different URLs answer the same question. The URL by default. */
  key?: string;
  /** Completes a partial answer with the one already kept. */
  merge?: (kept: T | undefined, next: T) => T;
}

/** Fetches `url` and keeps the answer. Callers asking for the same URL at the same time share one request. */
export function load<T>(url: string, { key = url, merge }: FetchOptions<T> = {}): Promise<T> {
  const running = inFlight.get(url);
  if (running) return running as Promise<T>;
  const started = generation;
  const request = api<T>(url)
    .then((next) => {
      if (started !== generation) return next;
      const data = merge ? merge(entries.get(key)?.data as T | undefined, next) : next;
      store(key, data);
      return data;
    })
    .finally(() => {
      if (inFlight.get(url) === request) inFlight.delete(url);
    });
  inFlight.set(url, request);
  return request;
}

/** Starts a request whose answer a component is about to need. */
export function prefetch(url: string) {
  if (!isFresh(url)) load(url).catch(() => {});
}

export function clearCache() {
  generation++;
  entries.clear();
  inFlight.clear();
  clearTimeout(saving);
  saving = undefined;
  try {
    localStorage.removeItem(STORE_KEY);
  } catch {}
}

if (typeof window !== 'undefined') {
  window.addEventListener('ml:logout', clearCache);
  window.addEventListener('ml:changed', clearCache);
  window.addEventListener('pagehide', () => saving && save());
}

// ---------- kept in the browser between visits

const STORE_KEY = 'ml_cache';
const STORE_MS = 24 * 3_600_000;
const STORE_MAX = 40;
const STORE_CHARS = 1_000_000;
/** Answers can change shape between releases, so they're only read back by the build that wrote them (the file name has its hash). */
const BUILD = import.meta.url;

/** The aggregate numbers and the list of websites. Never the people: visitors, customers and live views stay in memory. */
const KEEP = /^\/api\/(sites$|sites-overview\?|sites\/[\w-]+\/(overview|breakdown)\?)/;

/** The same answer without what shouldn't sit in browser storage: API keys, and the names on the chart's payments. */
export function forStorage(key: string, data: any): unknown {
  if (key === '/api/sites') return data.map((s: object) => ({ ...s, api_key: '' }));
  if (/\/overview\?/.test(key) && data?.series) {
    return { ...data, series: data.series.map((p: any) => (p.customers?.length ? { ...p, customers: p.customers.map((c: object) => ({ ...c, name: null })) } : p)) };
  }
  return data;
}

let saving: ReturnType<typeof setTimeout> | undefined;
function scheduleSave() {
  if (typeof localStorage === 'undefined' || saving) return;
  saving = setTimeout(save, 1000);
}

export function save() {
  clearTimeout(saving);
  saving = undefined;
  const owner = rememberedMe()?.user?.id;
  if (!owner) return;
  const kept: [string, Entry][] = [];
  let size = 0;
  // Newest first, until the budget is used.
  for (const [key, e] of [...entries].reverse()) {
    if (kept.length === STORE_MAX) break;
    if (!KEEP.test(key)) continue;
    const entry = { at: e.at, data: forStorage(key, e.data) };
    size += JSON.stringify(entry).length;
    if (size > STORE_CHARS) break;
    kept.push([key, entry]);
  }
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({ build: BUILD, owner, entries: kept.reverse() }));
  } catch {}
}

/** Reads back what the last visit kept, for the same account only. Called once, before the first render. */
export function restore(now = Date.now()) {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null');
    if (!saved || saved.build !== BUILD || saved.owner !== rememberedMe()?.user?.id) return;
    for (const [key, e] of saved.entries as [string, Entry][]) {
      // `at` in the past, so it's shown but always fetched again.
      if (now - e.at < STORE_MS) entries.set(key, { data: e.data, at: Math.min(e.at, now - FRESH_MS) });
    }
  } catch {}
}
