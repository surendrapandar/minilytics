import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The real tracker script in cookieless mode, over a small stand-in for the browser. */

const source = readFileSync(new URL('../public/js/script.js', import.meta.url), 'utf8');

function browser() {
  const listeners: Record<string, ((e?: any) => void)[]> = {};
  const on = (type: string, fn: (e?: any) => void) => void (listeners[type] ??= []).push(fn);
  const sent: { via: 'fetch' | 'beacon'; body: any }[] = [];
  let answer!: (res: unknown) => void;
  const attrs: Record<string, string> = { 'data-website-id': 'site1', 'data-cookieless': '' };
  const document: any = {
    currentScript: { src: 'https://a.example/js/script.js', getAttribute: (n: string) => attrs[n] ?? null, hasAttribute: (n: string) => n in attrs },
    visibilityState: 'visible', readyState: 'complete', referrer: '', cookie: '', documentElement: {}, querySelectorAll: () => [], addEventListener: on,
  };
  const window: any = {
    document,
    location: { href: 'https://shop.example/', hostname: 'shop.example', protocol: 'https:', pathname: '/', search: '' },
    navigator: { sendBeacon: (_: string, blob: { text: string }) => (sent.push({ via: 'beacon', body: JSON.parse(blob.text) }), true) },
    screen: { width: 390 }, addEventListener: on,
  };
  const fetch = (_: string, init: { body: string }) => {
    sent.push({ via: 'fetch', body: JSON.parse(init.body) });
    return new Promise((resolve) => (answer = resolve));
  };
  const Blob = class { text: string; constructor(parts: string[]) { this.text = parts.join(''); } };
  const localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  new Function('window', 'document', 'screen', 'fetch', 'Blob', 'localStorage', source)(window, document, window.screen, fetch, Blob, localStorage);
  return {
    goal: (name: string, props?: object) => window.minilytics('goal', name, props),
    goals: () => sent.filter((s) => s.body.t === 'goal'),
    answerPageview: async () => {
      answer({ status: 202, json: async () => ({ vid: 'v1', sid: 's1' }) });
      await vi.advanceTimersByTimeAsync(0);
    },
    fire: (type: string) => listeners[type]?.forEach((fn) => fn({})),
    hide() { document.visibilityState = 'hidden'; this.fire('visibilitychange'); },
  };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('cookieless tracker: goals wait for the ids of their pageview', () => {
  it('sends them with those ids once the pageview is answered', async () => {
    const b = browser();
    b.goal('signup');
    expect(b.goals()).toEqual([]);
    await b.answerPageview();
    expect(b.goals().map((g) => g.body)).toMatchObject([{ n: 'signup', vid: 'v1', sid: 's1' }]);
  });

  it('sends them, once, when the page is hidden before the answer', async () => {
    const b = browser();
    b.goal('signup');
    b.hide();
    expect(b.goals()).toMatchObject([{ via: 'beacon', body: { n: 'signup' } }]);
    b.fire('pagehide');
    await b.answerPageview();
    await vi.advanceTimersByTimeAsync(5000);
    expect(b.goals()).toHaveLength(1);
  });

  it('sends them after 3 seconds when there is no answer', async () => {
    const b = browser();
    b.goal('signup');
    await vi.advanceTimersByTimeAsync(3000);
    expect(b.goals()).toHaveLength(1);
  });

  it('keeps the props each goal was called with', async () => {
    const b = browser();
    const props = { plan: 'a' };
    b.goal('pick', props);
    props.plan = 'b';
    b.goal('pick', props);
    await b.answerPageview();
    expect(b.goals().map((g) => g.body.p)).toEqual([{ plan: 'a' }, { plan: 'b' }]);
  });
});
