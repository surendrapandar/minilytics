import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The dashboard's cache decides what someone sees before the server has answered: it must never be another account's numbers. */

const listeners = new Map<string, () => void>();
const storage = new Map<string, string>();
vi.stubGlobal('window', { addEventListener: (n: string, f: () => void) => listeners.set(n, f), dispatchEvent: (e: Event) => listeners.get(e.type)?.() });
vi.stubGlobal('localStorage', {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => storage.set(k, v),
  removeItem: (k: string) => storage.delete(k),
});
let answers: ((body: unknown, status?: number) => void)[] = [];
const fetched = vi.fn((_url: string, _init?: RequestInit) => new Promise<Response>((r) => answers.push((b, status = 200) => r(new Response(JSON.stringify(b), { status })))));
vi.stubGlobal('fetch', fetched);

const { api } = await import('../src/dashboard/lib/api');
const { clearCache, isFresh, load, peek, prefetch, restore, save, store } = await import('../src/dashboard/lib/cache');
const { rememberMe } = await import('../src/dashboard/lib/session');
const signIn = (id: string) => rememberMe({ loggedIn: true, hosted: true, user: { id, paid: true } } as any);

beforeEach(() => {
  clearCache();
  storage.clear();
  answers = [];
  fetched.mockClear();
  signIn('ann');
});

describe('requests', () => {
  it('are shared while running, and not repeated right after', async () => {
    prefetch('/api/sites');
    const both = Promise.all([load('/api/sites'), load('/api/sites')]);
    answers[0]([1]);
    expect(await both).toEqual([[1], [1]]);
    prefetch('/api/sites');
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it('keep the last good answer when one fails', async () => {
    store('/x', 'old');
    const p = load('/x');
    answers[0]({ error: 'down' }, 500);
    await expect(p).rejects.toThrow('down');
    expect(peek('/x')?.data).toBe('old');
  });

  it('complete a partial answer with the one kept', async () => {
    store('k', { a: 1, prev: 5 });
    const p = load<any>('/x?prev=0', { key: 'k', merge: (kept, next) => ({ ...kept, ...next }) });
    answers[0]({ a: 2 });
    expect(await p).toEqual({ a: 2, prev: 5 });
    expect(peek('k')?.data).toEqual({ a: 2, prev: 5 });
  });
});

describe('is dropped', () => {
  it.each(['ml:logout', 'ml:changed'])('on %s, along with answers still on their way', async (event) => {
    store('/a', 1);
    save();
    const p = load('/b');
    listeners.get(event)!();
    answers[0](2);
    await p;
    expect([peek('/a'), peek('/b'), storage.has('ml_cache')]).toEqual([undefined, undefined, false]);
  });

  it('after a change made through the API, not after reading', async () => {
    store('/a', 1);
    const read = api('/b');
    answers[0]({});
    await read;
    expect(peek('/a')?.data).toBe(1);
    const change = api('/a', { method: 'PATCH', json: {} });
    answers[1]({});
    await change;
    expect(peek('/a')).toBeUndefined();
  });
});

describe('kept in the browser', () => {
  /** What the next visit starts with: storage survives, memory doesn't. */
  const reopen = (now?: number) => {
    const kept = storage.get('ml_cache');
    clearCache();
    if (kept) storage.set('ml_cache', kept);
    restore(now);
  };

  it('is shown on the next visit but always fetched again', () => {
    store('/api/sites/a1/breakdown?period=30d&dim=page', [1]);
    save();
    reopen();
    expect(peek('/api/sites/a1/breakdown?period=30d&dim=page')?.data).toEqual([1]);
    expect(isFresh('/api/sites/a1/breakdown?period=30d&dim=page')).toBe(false);
  });

  it('never holds API keys or the people behind the numbers', () => {
    store('/api/sites', [{ id: 'a1', api_key: 'ml_secret' }]);
    store('/api/sites/a1/overview?period=30d', { series: [{ customers: [{ id: 'v1', name: 'jane@example.com' }] }] });
    store('/api/sites/a1/customers?period=30d', [{ email: 'jane@example.com' }]);
    store('/api/sites/a1/visitors?period=30d', [{ email: 'jane@example.com' }]);
    save();
    expect(storage.get('ml_cache')).toContain('a1');
    expect(storage.get('ml_cache')).not.toMatch(/ml_secret|jane|customers\?|visitors\?/);
  });

  it('is only read back by the same account, within a day', () => {
    store('/api/sites', [{ id: 'a1' }]);
    save();
    signIn('bob');
    reopen();
    expect(peek('/api/sites')).toBeUndefined();
    signIn('ann');
    store('/api/sites', [{ id: 'a1' }]);
    save();
    reopen(Date.now() + 25 * 3_600_000);
    expect(peek('/api/sites')).toBeUndefined();
  });
});
