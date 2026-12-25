import { readdirSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getPlatformProxy } from 'wrangler';
import type { Site } from '../src/worker/env';
import { breakdown, ctxFor, overview } from '../src/worker/stats';

/**
 * What a dashboard load costs in D1 rows read, on the real engine (workerd), with a budget per query. Rows read are
 * both the time a query takes and what Cloudflare counts against the daily limit, so a change that blows a budget
 * should be a decision, not an accident. The data is generated from a fixed seed.
 */

const DAY = 86_400_000;
const NOW = Date.now();
const SESSIONS = 2000; // spread over 60 days
const IN_RANGE = SESSIONS / 2; // of those, about how many a 30-day range holds
const PAYERS = 80;
const site = { id: 'site1', domain: 'example.com', timezone: 'UTC', currency: 'USD', created_at: NOW - 60 * DAY } as Site;

let dir: string;
let proxy: Awaited<ReturnType<typeof getPlatformProxy<{ DB: D1Database }>>>;
let db: D1Database;
let events = 0;
let read: number[] = [];
/** The database, noting the rows each batched statement read. */
let counted: D1Database;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ml-d1-'));
  writeFileSync(join(dir, 'wrangler.json'), JSON.stringify({ name: 't', compatibility_date: '2025-09-01', d1_databases: [{ binding: 'DB', database_name: 'x', database_id: 'x' }] }));
  proxy = await getPlatformProxy<{ DB: D1Database }>({ configPath: join(dir, 'wrangler.json'), persist: false });
  db = proxy.env.DB;
  counted = {
    prepare: (sql: string) => db.prepare(sql),
    batch: async (list: D1PreparedStatement[]) => {
      const res = await db.batch(list);
      read = res.map((r) => r.meta.rows_read);
      return res;
    },
  } as unknown as D1Database;

  // The final schema, taken from the migrations as SQLite understood them.
  const lite = new DatabaseSync(':memory:');
  const migrations = new URL('../migrations/', import.meta.url);
  for (const f of readdirSync(migrations).filter((f) => f.endsWith('.sql')).sort()) lite.exec(readFileSync(new URL(f, migrations), 'utf8'));
  const schema = lite.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type = 'table' DESC").all();
  await db.batch(schema.map((r) => db.prepare(String(r.sql))));

  let seed = 7;
  const rnd = (n: number) => ((seed = (seed * 16807) % 2147483647) % n);
  const list: D1PreparedStatement[] = [];
  const session = db.prepare(
    "INSERT INTO sessions (site_id, id, visitor_id, started_at, last_seen_at, pageviews, source, channel, country, browser) VALUES ('site1', ?, ?, ?, ?, 1, 'Direct', 'Direct', ?, 'Chrome')",
  );
  const event = db.prepare("INSERT INTO events (site_id, session_id, visitor_id, ts, type, name, path) VALUES ('site1', ?, ?, ?, ?, ?, ?)");
  const pay = db.prepare("INSERT INTO payments (id, site_id, provider, ts, amount, kind, currency, visitor_id, session_id) VALUES (?, 'site1', 'api', ?, ?, ?, 'USD', ?, ?)");
  for (let i = 0; i < SESSIONS; i++) {
    const v = `v${rnd(1500)}`;
    const at = NOW - 60_000 - rnd(60) * DAY - rnd(DAY);
    list.push(session.bind(`s${i}`, v, at, at + 60_000, ['US', 'IN', null][rnd(3)]));
    for (let k = 0; k < 3; k++, events++) list.push(event.bind(`s${i}`, v, at + k, 'pageview', null, `/p${rnd(12)}`));
    if (rnd(10) === 0) (events++, list.push(event.bind(`s${i}`, v, at + 5, 'goal', `g${rnd(3)}`, '/')));
    if (rnd(10) === 0) (events++, list.push(event.bind(`s${i}`, v, at + 6, 'outbound', `https://x.dev/${rnd(3)}`, '/')));
    // Payers with repeat payments, refunds, and one payment that never found its visitor.
    if (i < PAYERS) for (const [n, amount] of [[1, 1900], [2, 2900], [3, -1900]]) list.push(pay.bind(`pay${i}-${n}`, NOW - rnd(50) * DAY - rnd(DAY), amount, amount < 0 ? 'refund' : 'payment', i ? v : null, i ? `s${i}` : null));
  }
  for (let i = 0; i < list.length; i += 500) await db.batch(list.slice(i, i + 500));
}, 60_000);

afterAll(async () => {
  await proxy?.dispose();
  rmSync(dir, { recursive: true, force: true });
});

const ctx = (q: Parameters<typeof ctxFor>[2] = { period: '30d' }) => ctxFor(counted, site, q);

describe('rows read', () => {
  it('lists goals and exit links without reading pageviews', async () => {
    for (const dim of ['goal', 'exit_link']) {
      expect((await breakdown(ctx(), dim)).length).toBeGreaterThan(0);
      expect(read[0]).toBeLessThan(events * 0.1);
    }
  });

  it.each(['page', 'goal', 'exit_link'])('finds revenue by %s from the customers, not from every event', async (dim) => {
    await breakdown(ctx(), dim);
    expect(read[1]).toBeLessThan(PAYERS * 25);
  });

  it.each(['channel', 'country', 'browser'])('reads only the sessions of the range, once, for %s', async (dim) => {
    await breakdown(ctx(), dim);
    expect(read[0]).toBeLessThan(IN_RANGE * 2.2); // the row, and its place in the grouping
  });

  it('loads the overview within budget', async () => {
    await overview(ctx());
    expect(read.reduce((a, b) => a + b, 0)).toBeLessThan(IN_RANGE * 5);
  });
});

describe('revenue by page, goal and exit link', () => {
  /** The straightforward query: every event of the period, joined to the payments of its visitor. */
  const plain = async (type: string, col: string, c: ReturnType<typeof ctx>, where = '') =>
    (
      await db
        .prepare(
          `SELECT ev.label, SUM(p.amount) AS revenue, COUNT(DISTINCT p.visitor_id) AS customers
           FROM (SELECT DISTINCT e.${col} AS label, e.visitor_id FROM events e JOIN sessions s ON s.site_id = e.site_id AND s.id = e.session_id
                 WHERE e.site_id = 'site1' AND e.type = ? AND e.ts >= ? AND e.ts < ? ${where}) ev
           JOIN payments p ON p.site_id = 'site1' AND p.visitor_id = ev.visitor_id AND p.ts >= ? AND p.ts < ? GROUP BY ev.label`,
        )
        .bind(type, c.range.from, c.range.to, c.range.from, c.range.to)
        .all<{ label: string; revenue: number; customers: number }>()
    ).results;

  it.each([
    ['page', 'pageview', 'path', undefined, ''],
    ['goal', 'goal', 'name', undefined, ''],
    ['exit_link', 'outbound', 'name', undefined, ''],
    ['page', 'pageview', 'path', { country: 'US' }, "AND s.country = 'US'"],
    ['goal', 'goal', 'name', { page: '/p1' }, "AND EXISTS (SELECT 1 FROM events x WHERE x.site_id = 'site1' AND x.session_id = s.id AND x.type = 'pageview' AND x.path = '/p1')"],
  ])('%s matches the plain query (%s by %s, filters %j)', async (dim, type, col, filters, where) => {
    const c = ctx({ period: '30d', filters: filters && JSON.stringify(filters) });
    const expected = new Map((await plain(type, col, c, where)).map((r) => [r.label, [r.revenue, r.customers]]));
    const rows = await breakdown(c, dim, 500);
    expect(expected.size).toBeGreaterThan(0);
    for (const r of rows) expect([r.label, r.revenue, r.customers]).toEqual([r.label, ...(expected.get(r.label!) ?? [0, 0])]);
    expect(rows.filter((r) => r.customers > 0)).toHaveLength(expected.size);
  });
});
