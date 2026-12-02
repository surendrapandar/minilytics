import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Site } from '../src/worker/env';
import { chartLabels, resolveRange, tzOffset } from '../src/worker/lib/time';
import { overview, sparklines } from '../src/worker/stats';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// 3 Dec 2026 10:00 in Jakarta (03:00 UTC): early in the site's day, late in UTC's previous day.
const NOW = Date.UTC(2026, 11, 3, 3, 0);

/** D1 on top of node:sqlite, with the real migrations. */
function fakeD1() {
  const sql = new DatabaseSync(':memory:');
  for (const f of readdirSync('migrations').sort()) sql.exec(readFileSync(`migrations/${f}`, 'utf8'));
  const prepare = (q: string) => {
    let params: unknown[] = [];
    const stmt = {
      bind: (...p: unknown[]) => ((params = p), stmt),
      all: async () => ({ results: sql.prepare(q).all(...(params as never[])) }),
      run: async () => sql.prepare(q).run(...(params as never[])),
    };
    return stmt;
  };
  const db = { prepare, batch: (s: { all: () => Promise<unknown> }[]) => Promise.all(s.map((x) => x.all())) } as unknown as D1Database;
  return { sql, db };
}

const site = { id: 's1', timezone: 'Asia/Jakarta', currency: 'USD', created_at: 0 } as Site;

describe('chart buckets', () => {
  it('leaves out the day that is still in progress', () => {
    const r = resolveRange({ period: '30d' }, site.timezone, 0, NOW);
    const off = tzOffset(site.timezone, r.to);
    const labels = chartLabels(r, off, NOW);
    expect(labels).toHaveLength(29);
    expect(labels.at(-1)).toBe('2026-12-02');
  });
  it('keeps the current hour on hourly charts', () => {
    const now = NOW + 30 * 60_000;
    const r = resolveRange({ period: 'today' }, site.timezone, 0, now);
    expect(chartLabels(r, tzOffset(site.timezone, r.to), now).at(-1)).toBe('2026-12-03T10:00');
  });
  it('charts the current hour of a rolling 24 hours', () => {
    const now = NOW + 52 * 60_000;
    const r = resolveRange({ period: '24h' }, 'UTC', 0, now);
    const labels = chartLabels(r, 0, now);
    expect(labels[0]).toBe('2026-12-02T03:00');
    expect(labels.at(-1)).toBe('2026-12-03T03:00');
  });
  it('keeps the last day of a range that has ended', () => {
    const r = resolveRange({ period: 'custom', from: '2026-11-01', to: '2026-11-30' }, site.timezone, 0, NOW);
    expect(chartLabels(r, tzOffset(site.timezone, r.to), NOW).at(-1)).toBe('2026-11-30');
  });
});

describe('all-websites overview', () => {
  beforeEach(() => vi.useFakeTimers({ now: NOW, toFake: ['Date'] }));
  afterEach(() => vi.useRealTimers());

  it('matches the site dashboard totals and chart', async () => {
    const { sql, db } = fakeD1();
    const ins = sql.prepare(
      `INSERT INTO sessions (site_id, id, visitor_id, started_at, last_seen_at, pageviews, source, channel) VALUES ('s1', ?, ?, ?, ?, 1, 'Direct', 'Direct')`,
    );
    // One visit every 5 hours for 40 days, so visits fall on both sides of every range edge.
    for (let i = 0, t = NOW - 40 * DAY; t < NOW; i++, t += 5 * HOUR) ins.run(`x${i}`, `v${i}`, t, t);
    sql
      .prepare(`INSERT INTO payments (id, site_id, provider, ts, amount, currency, kind) VALUES ('p1', 's1', 'stripe', ?, 500, 'USD', 'payment')`)
      .run(NOW - 30 * DAY + 2 * HOUR);

    const range = resolveRange({ period: '30d' }, site.timezone, 0, NOW);
    const dash = await overview({ db, site, range, filters: {}, offset: tzOffset(site.timezone, range.to) });
    const [spark] = await sparklines(db, [site], '30d', NOW);

    expect(spark.visitors).toBe(dash.current.visitors);
    expect(spark.revenue).toBe(dash.current.revenue);
    expect(spark.series.map((s) => s.visitors)).toEqual(dash.series.map((s) => s.visitors));
    expect(spark.series.map((s) => s.revenue)).toEqual(dash.series.map((s) => s.revenue));
    expect(dash.series.at(-1)!.bucket).toBe('2026-12-02');
  });
});
