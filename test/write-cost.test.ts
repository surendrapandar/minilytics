import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { ingest } from '../src/worker/collect';
import type { Site } from '../src/worker/env';
import { stripePaymentIsElsewhere } from '../src/worker/payments';

/**
 * D1's free plan allows 100,000 rows written a day, and a new visit is by far the most common write.
 * These keep its cost down without losing a pageview. Real schema in node:sqlite (Node 22.5+).
 */

let db: DatabaseSync;
let ran: { sql: string; plan: string }[];
/** Runs once, right after the "does this session exist?" check: lets a test slip a concurrent event in. */
let afterCheck: (() => Promise<void>) | null;

function d1(): D1Database {
  const stmt = (sql: string, params: any[] = []) => {
    const exec = () => {
      ran.push({ sql, plan: db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params).map((r) => String(r.detail)).join('\n') });
      return db.prepare(sql).all(...params);
    };
    return {
      bind: (...p: any[]) => stmt(sql, p),
      all: async () => ({ results: exec() }),
      first: async () => {
        const row = exec()[0] ?? null;
        const hook = afterCheck;
        afterCheck = null;
        await hook?.();
        return row;
      },
      run: async () => ({ results: exec() }),
      _all: () => ({ results: exec() }),
    };
  };
  return { prepare: (sql: string) => stmt(sql), batch: async (list: any[]) => list.map((s) => s._all()) } as unknown as D1Database;
}

const site = { id: 'site0001', domain: 'example.com', timezone: 'UTC', currency: 'USD' } as Site;
const geo = { country: 'US', region: null, city: null, lat: null, lon: null };
const send = (t: string, extra = {}) =>
  ingest(d1(), site, { w: site.id, t, u: '', vid: 'visitor01', sid: 'session01', ...extra }, new URL('https://example.com/a'), 'Mozilla/5.0', geo, 1_000);
const session = () => db.prepare('SELECT pageviews, goals, entry_page, source FROM sessions').all().map((r) => ({ ...r }));

beforeEach(() => {
  db = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(f, dir), 'utf8'));
  for (const id of ['site0001', 'site0002'])
    db.prepare("INSERT INTO sites (id, name, domain, api_key, created_at) VALUES (?, 'S', 'example.com', ?, 0)").run(id, id);
  ran = [];
  afterCheck = null;
});

describe('cost of a new visit', () => {
  it('is three inserts and no update', async () => {
    await send('pageview');
    const writes = ran.map((r) => r.sql.trim()).filter((s) => !s.startsWith('SELECT'));
    expect(writes).toHaveLength(3);
    expect(writes.every((s) => s.startsWith('INSERT'))).toBe(true);
    expect(session()).toMatchObject([{ pageviews: 1, goals: 0, entry_page: '/a' }]);
  });

  it('does not index visitors beyond the primary key', () => {
    const own = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'visitors' AND sql IS NOT NULL").all();
    expect(own).toEqual([]);
  });
});

describe('pageviews stay exact', () => {
  it('counts later pageviews', async () => {
    await send('pageview');
    await send('pageview');
    expect(session()).toMatchObject([{ pageviews: 2 }]);
  });

  it('counts a goal that opens the session, then its pageview', async () => {
    await send('goal', { n: 'signup' });
    expect(session()).toMatchObject([{ pageviews: 0, goals: 1 }]);
    await send('pageview');
    expect(session()).toMatchObject([{ pageviews: 1, goals: 1 }]);
  });

  it.each([
    ['pageview', 'pageview', 2, 0],
    ['pageview', 'goal', 1, 1],
    ['goal', 'pageview', 1, 1],
  ])('when a %s and a %s both open the session', async (first, second, pageviews, goals) => {
    afterCheck = () => send(second, { n: 'signup' });
    await send(first, { n: 'signup' });
    expect(session()).toMatchObject([{ pageviews, goals }]);
  });
});

it('finds the site of a visitor through the primary key', async () => {
  await send('pageview');
  ran = [];
  expect(await stripePaymentIsElsewhere(d1(), site, { visitorId: 'visitor01' })).toBe(false);
  expect(await stripePaymentIsElsewhere(d1(), { ...site, id: 'site0002' }, { visitorId: 'visitor01' })).toBe(true);
  expect(await stripePaymentIsElsewhere(d1(), site, { visitorId: 'nobody01' })).toBe(false);
  for (const { plan } of ran) expect(plan).toMatch(/SEARCH v USING (COVERING )?INDEX sqlite_autoindex_visitors_1 \(site_id=\? AND id=\?\)/);
});
