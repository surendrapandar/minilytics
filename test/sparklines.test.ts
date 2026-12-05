import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { sparklines } from '../src/worker/stats';

/** The real schema, applied in migration order to an in-memory SQLite, behind a minimal D1 stand-in. */
function d1() {
  const db = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(f, dir), 'utf8'));
  const stmt = (sql: string, params: any[] = []) => ({
    bind: (...p: any[]) => stmt(sql, p),
    _all: () => ({ results: db.prepare(sql).all(...params) }),
  });
  return { db, d1: { prepare: (sql: string) => stmt(sql), batch: async (list: any[]) => list.map((s) => s._all()) } as unknown as D1Database };
}

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 1);

describe('sites overview', () => {
  it('reports the previous equal span next to the current one', async () => {
    const { db, d1: D1 } = d1();
    db.exec(`INSERT INTO sites (id, name, domain, api_key, created_at) VALUES ('s1', 'One', 'one.dev', 'k', 0)`);
    const session = db.prepare(`INSERT INTO sessions (site_id, id, visitor_id, started_at, last_seen_at, source, channel) VALUES ('s1', ?, ?, ?, ?, 'Direct', 'Direct')`);
    const pay = db.prepare(`INSERT INTO payments (id, site_id, provider, ts, amount, currency) VALUES (?, 's1', 'api', ?, ?, 'USD')`);
    // This week: 3 visitors (one twice), $50. The week before: 2 visitors, $20. Older: ignored.
    for (const [id, v, ago] of [['a', 'v1', 1], ['b', 'v2', 2], ['c', 'v3', 3], ['d', 'v1', 4], ['e', 'v4', 8], ['f', 'v5', 9], ['g', 'v6', 20]] as const)
      session.run(id, v, NOW - ago * DAY, NOW - ago * DAY);
    for (const [id, ago, amount] of [['p1', 1, 3000], ['p2', 5, 2000], ['p3', 10, 2000], ['p4', 30, 9000]] as const) pay.run(id, NOW - ago * DAY, amount);

    const [s] = await sparklines(D1, ['s1'], '7d', NOW);
    expect(s).toMatchObject({ visitors: 3, revenue: 5000, prevVisitors: 2, prevRevenue: 2000 });
  });

  it('skips the previous span when asked, with the same current totals', async () => {
    const { db, d1: D1 } = d1();
    db.exec(`INSERT INTO sites (id, name, domain, api_key, created_at) VALUES ('s1', 'One', 'one.dev', 'k', 0)`);
    db.prepare(`INSERT INTO sessions (site_id, id, visitor_id, started_at, last_seen_at, source, channel) VALUES ('s1', 'a', 'v1', ?, ?, 'Direct', 'Direct')`).run(NOW - DAY, NOW - DAY);
    const [s] = await sparklines(D1, ['s1'], '7d', NOW, false);
    expect(s.visitors).toBe(1);
    expect(s).not.toHaveProperty('prevVisitors');
    expect(s).not.toHaveProperty('prevRevenue');
  });

  it('reports zero before the first visit', async () => {
    const { db, d1: D1 } = d1();
    db.exec(`INSERT INTO sites (id, name, domain, api_key, created_at) VALUES ('s1', 'One', 'one.dev', 'k', 0)`);
    const [s] = await sparklines(D1, ['s1'], '30d', NOW);
    expect(s).toMatchObject({ prevVisitors: 0, prevRevenue: 0 });
  });
});
