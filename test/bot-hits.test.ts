import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../src/worker/index';
import { forgetSite } from '../src/worker/env';

/**
 * Bot analytics stores one counter per (15-minute slot, bot, page) instead of a row per request.
 * Runs the real Worker against the real schema in node:sqlite (Node 22.5+).
 */

function schemaDb() {
  const db = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(f, dir), 'utf8'));
  return db;
}

/** A D1 stand-in over node:sqlite that records each statement's query plan. */
function d1(db: DatabaseSync, plans: { sql: string; plan: string[] }[]) {
  const stmt = (sql: string, params: any[] = []) => {
    const exec = () => {
      plans.push({ sql, plan: db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params).map((r) => String(r.detail)) });
      return db.prepare(sql).all(...params);
    };
    return {
      bind: (...p: any[]) => stmt(sql, p),
      all: async () => ({ results: exec() }),
      first: async () => exec()[0] ?? null,
      run: async () => ({ results: exec() }),
      _all: () => ({ results: exec() }),
    };
  };
  return { prepare: (sql: string) => stmt(sql), batch: async (list: any[]) => list.map((s) => s._all()) } as unknown as D1Database;
}

const SITE = 'botsite01';
const KEY = 'key_bots_0123456789';
const ctx = { waitUntil() {}, passThroughOnException() {} } as any;
let db: DatabaseSync;
let plans: { sql: string; plan: string[] }[];
let env: any;

beforeEach(() => {
  db = schemaDb();
  plans = [];
  // created_at far in the past so "custom" day ranges aren't clipped to the site's creation.
  db.prepare("INSERT INTO sites (id, name, domain, timezone, currency, api_key, created_at) VALUES (?, 'Bots', 'example.com', 'Asia/Kolkata', 'USD', ?, 0)").run(SITE, KEY);
  env = { DB: d1(db, plans), ASSETS: { fetch: async () => new Response('') }, ADMIN_PASSWORD: 'pw', SESSION_SECRET: 'secret-secret-secret-secret-secret' };
  forgetSite(SITE);
});
afterEach(() => vi.useRealTimers());

const report = (body: unknown) =>
  app.fetch(
    new Request('https://a.example/api/v1/bots', { method: 'POST', headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    env,
    ctx,
  );

async function stats(query: string) {
  const login = await app.fetch(
    new Request('https://a.example/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': '1.1.1.1' }, body: '{"password":"pw"}' }),
    env,
    ctx,
  );
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const res = await app.fetch(new Request(`https://a.example/api/sites/${SITE}/bots?${query}`, { headers: { cookie } }), env, ctx);
  expect(res.status).toBe(200);
  return res.json() as Promise<any>;
}

describe('bot hit counters', () => {
  it('count every request exactly, in one row per bot and page per slot', async () => {
    for (let i = 0; i < 5; i++) expect((await report({ url: 'https://example.com/pricing?x=1', user_agent: 'GPTBot/1.0' })).status).toBe(202);
    await report({ url: 'https://example.com/pricing', user_agent: 'Mozilla/5.0 Chrome/129.0 Safari/537.36' }); // human: ignored
    const rows = db.prepare('SELECT bot, path, requests FROM bot_hits').all();
    expect(rows).toEqual([{ bot: 'GPTBot', path: '/pricing', requests: 5 }]);
    const s = await stats('period=today');
    expect(s.total).toEqual({ requests: 5, bots: 1 });
    expect(s.recent[0]).toMatchObject({ bot: 'GPTBot', path: '/pricing', requests: 5 });
  });

  it('merge repeats inside a batch into one write and reject an off-site batch whole', async () => {
    const hit = (path: string, ua = 'ClaudeBot/1.0') => ({ url: `https://example.com${path}`, user_agent: ua });
    expect((await report({ hits: [hit('/a'), hit('/a'), hit('/a'), hit('/b', 'Googlebot/2.1')] })).status).toBe(202);
    const writes = plans.filter((p) => p.sql.includes('INSERT INTO bot_hits'));
    expect(writes).toHaveLength(2);
    expect(db.prepare('SELECT SUM(requests) AS n FROM bot_hits').get()).toEqual({ n: 4 });
    expect((await report({ hits: [hit('/a'), { url: 'https://evil.example/', user_agent: 'GPTBot' }] })).status).toBe(403);
    expect((await report({ hits: Array.from({ length: 101 }, () => hit('/a')) })).status).toBe(400);
    expect(db.prepare('SELECT SUM(requests) AS n FROM bot_hits').get()).toEqual({ n: 4 });
  });

  it('put requests on the right day in a +5:30 time zone', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // 00:10 IST on 23 Oct = 18:40 UTC on 22 Oct; 23:50 IST on 22 Oct = 18:20 UTC on 22 Oct.
    vi.setSystemTime(Date.UTC(2026, 9, 22, 18, 40));
    await report({ url: 'https://example.com/', user_agent: 'GPTBot' });
    vi.setSystemTime(Date.UTC(2026, 9, 22, 18, 20));
    await report({ url: 'https://example.com/', user_agent: 'GPTBot' });
    await report({ url: 'https://example.com/', user_agent: 'GPTBot' });
    vi.setSystemTime(Date.UTC(2026, 9, 24, 12, 0));
    expect((await stats('period=custom&from=2026-10-22&to=2026-10-22')).total.requests).toBe(2);
    expect((await stats('period=custom&from=2026-10-23&to=2026-10-23')).total.requests).toBe(1);
  });

  it('read through the (site, slot) key and look the site key up by index', async () => {
    await report({ url: 'https://example.com/', user_agent: 'GPTBot' });
    expect(plans.find((p) => p.sql.includes('WHERE api_key = ?'))!.plan.join(' ')).toMatch(/USING (COVERING )?INDEX sites_api_key/);
    plans.length = 0;
    await stats('period=30d');
    const reads = plans.filter((p) => p.sql.includes('FROM bot_hits'));
    expect(reads.length).toBeGreaterThan(0);
    for (const r of reads) expect(r.plan.join(' ')).toMatch(/SEARCH bot_hits USING PRIMARY KEY \(site_id=\? AND slot>\? AND slot<\?\)/);
  });

  it('read the range three times, not eight, and answer what the old per-section queries answered', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.UTC(2026, 11, 21, 12, 0));
    const now = Date.now();
    const bots = [['GPTBot', 'AI training'], ['ClaudeBot', 'AI training'], ['ChatGPT-User', 'AI assistant'], ['Googlebot', 'Search engine']];
    const ins = db.prepare('INSERT OR IGNORE INTO bot_hits VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let i = 0; i < 400; i++) {
      const [bot, category] = bots[rnd(4)];
      const slot = Math.floor((now - rnd(35 * 96) * 900_000) / 900_000) * 900_000; // some fall outside 30d
      ins.run(SITE, slot, bot, rnd(5) ? 'example.com' : 'www.example.com', `/p${rnd(150)}`, category, 1 + rnd(50), slot + i);
    }
    plans.length = 0;
    const s = await stats('period=30d&bot_group=training');
    expect(plans.filter(p => p.sql.includes('FROM bot_hits'))).toHaveLength(3);
    expect(plans.flatMap(p => p.plan).filter(d => /bot_hits/.test(d))).toHaveLength(3);
    expect(s.pages.length).toBeGreaterThan(20);

    const from = s.range.from, to = s.range.to;
    const w = `site_id = '${SITE}' AND slot >= ${Math.floor(from / 900_000) * 900_000} AND slot < ${to} AND category IN ('AI training')`;
    const q = (sql: string) => db.prepare(sql).all().map(r => ({ ...r }));
    const canon = (a: any[]) => a.map(r => JSON.stringify(Object.entries(r).sort())).sort();
    expect(s.total).toEqual(q(`SELECT COALESCE(SUM(requests), 0) AS requests, COUNT(DISTINCT bot) AS bots FROM bot_hits WHERE ${w}`)[0]);
    expect(s.bots).toEqual(q(`SELECT bot, category, SUM(requests) AS requests FROM bot_hits WHERE ${w} GROUP BY bot, category ORDER BY requests DESC, bot LIMIT 100`));
    expect(s.pages).toEqual(q(`SELECT path, SUM(requests) AS requests FROM bot_hits WHERE ${w} GROUP BY path ORDER BY requests DESC, path LIMIT 100`));
    expect(canon(s.recent)).toEqual(canon(q(`SELECT MAX(last_seen) AS ts, bot, category, hostname, path, SUM(requests) AS requests FROM bot_hits WHERE ${w}
      GROUP BY bot, category, hostname, path ORDER BY ts DESC LIMIT 30`)));
    expect(canon(s.pageBots)).toEqual(canon(q(`SELECT hostname, path, bot, category, SUM(requests) AS requests FROM bot_hits WHERE ${w} GROUP BY hostname, path, bot, category`)));
    const bucket = "strftime('%Y-%m-%d', (slot + 19800000) / 1000, 'unixepoch')";
    expect(canon(s.traffic)).toEqual(canon(q(`SELECT ${bucket} AS bucket, bot, category, SUM(requests) AS requests FROM bot_hits WHERE ${w} GROUP BY 1, bot, category`)));
    expect(canon(s.pageTraffic)).toEqual(canon(q(`SELECT ${bucket} AS bucket, path, SUM(requests) AS requests FROM bot_hits WHERE ${w}
      AND path IN (SELECT path FROM bot_hits WHERE ${w} GROUP BY path ORDER BY SUM(requests) DESC, path LIMIT 100) GROUP BY 1, path`)));
    const days = (a: any[]) => a.reduce((m, r) => m + r.requests, 0);
    expect(days(s.traffic)).toBe(s.total.requests);
    expect(new Set(s.pageTraffic.map((r: any) => r.path))).toEqual(new Set(s.pages.map((r: any) => r.path)));
    expect(days(s.pageTraffic)).toBe(days(s.pages));
  });
});
