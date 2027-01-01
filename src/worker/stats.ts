import type { Context } from 'hono';
import type { AppEnv, Site } from './env';
import { bucketLabels, bucketSql, resolveRange, tzOffset, type Range } from './lib/time';
import { convertForeignPayments } from './fx';
import { mrrStatement } from './mrr';
import { currencyDecimals } from './payments';

/** Filters that live on the session row (clicking a row in the dashboard adds one of these). */
const SESSION_FILTERS = [
  'channel',
  'source',
  'referrer_domain',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'ref',
  'country',
  'region',
  'city',
  'browser',
  'os',
  'device',
  'entry_page',
  'exit_page',
  'hostname',
] as const;

export type Filters = Partial<Record<(typeof SESSION_FILTERS)[number] | 'page' | 'goal', string>>;

export function parseFilters(raw: string | undefined): Filters {
  if (!raw) return {};
  try {
    const obj = JSON.parse(raw);
    const out: Filters = {};
    for (const k of [...SESSION_FILTERS, 'page', 'goal'] as const) {
      if (typeof obj[k] === 'string') out[k] = obj[k].slice(0, 500);
    }
    return out;
  } catch {
    return {};
  }
}

/** SQL + params restricting sessions `s` by the dashboard filters (not by time). */
function filterSql(f: Filters): { sql: string; params: unknown[] } {
  const parts: string[] = [];
  const params: unknown[] = [];
  for (const k of SESSION_FILTERS) {
    const v = f[k];
    if (v === undefined) continue;
    if (v === '') parts.push(`s.${k} IS NULL`);
    else {
      parts.push(`s.${k} = ?`);
      params.push(v);
    }
  }
  if (f.page) {
    parts.push(`EXISTS (SELECT 1 FROM events fe WHERE fe.site_id = s.site_id AND fe.session_id = s.id AND fe.type = 'pageview' AND fe.path = ?)`);
    params.push(f.page);
  }
  if (f.goal) {
    parts.push(`EXISTS (SELECT 1 FROM events fe WHERE fe.site_id = s.site_id AND fe.session_id = s.id AND fe.type = 'goal' AND fe.name = ?)`);
    params.push(f.goal);
  }
  return { sql: parts.length ? ' AND ' + parts.join(' AND ') : '', params };
}

const hasFilters = (f: Filters) => Object.keys(f).length > 0;

interface Ctx {
  db: D1Database;
  site: Site;
  range: Range;
  filters: Filters;
  offset: number;
}

export function makeCtx(c: Context<AppEnv>): Ctx {
  return ctxFor(c.env.DB, c.get('site'), c.req.query());
}

/** Same as makeCtx, for callers that aren't a dashboard request (the MCP server). */
export function ctxFor(
  db: D1Database,
  site: Site,
  q: { period?: string; from?: string; to?: string; granularity?: string; filters?: string },
): Ctx {
  const range = resolveRange(q, site.timezone, site.created_at);
  return { db, site, range, filters: parseFilters(q.filters), offset: tzOffset(site.timezone, range.to) };
}

function sessionsWhere(ctx: Ctx, from = ctx.range.from, to = ctx.range.to) {
  const f = filterSql(ctx.filters);
  return {
    sql: `s.site_id = ? AND s.started_at >= ? AND s.started_at < ?${f.sql}`,
    params: [ctx.site.id, from, to, ...f.params],
  };
}

/** Payments in the period; with filters, only those credited to a matching visit. */
function paymentsFrom(ctx: Ctx, from = ctx.range.from, to = ctx.range.to) {
  if (!hasFilters(ctx.filters)) {
    return { sql: `payments p WHERE p.site_id = ? AND p.ts >= ? AND p.ts < ?`, params: [ctx.site.id, from, to] };
  }
  const f = filterSql(ctx.filters);
  return {
    sql: `payments p JOIN sessions s ON s.site_id = p.site_id AND s.id = p.session_id
          WHERE p.site_id = ? AND p.ts >= ? AND p.ts < ?${f.sql}`,
    params: [ctx.site.id, from, to, ...f.params],
  };
}

const KPI_SQL = (where: string) => `
  SELECT COUNT(DISTINCT s.visitor_id) AS visitors, COUNT(*) AS sessions, COALESCE(SUM(s.pageviews), 0) AS pageviews,
         COALESCE(SUM(CASE WHEN s.pageviews <= 1 AND s.goals = 0 THEN 1 ELSE 0 END), 0) AS bounces,
         COALESCE(AVG(s.duration), 0) AS avg_duration
  FROM sessions s WHERE ${where}`;

const REVENUE_SQL = (from: string) => `
  SELECT COALESCE(SUM(p.amount), 0) AS revenue,
         COUNT(DISTINCT CASE WHEN p.kind = 'payment' AND p.renewal = 0 THEN COALESCE(p.visitor_id, p.id) END) AS customers,
         COALESCE(SUM(CASE WHEN p.kind = 'payment' THEN 1 ELSE 0 END), 0) AS payments
  FROM ${from}`;

interface KpiRow {
  visitors: number;
  sessions: number;
  pageviews: number;
  bounces: number;
  avg_duration: number;
}
interface RevRow {
  revenue: number;
  customers: number;
  payments: number;
}

function kpis(k: KpiRow, r: RevRow) {
  return {
    visitors: k.visitors,
    sessions: k.sessions,
    pageviews: k.pageviews,
    bounceRate: k.sessions ? k.bounces / k.sessions : 0,
    avgDuration: Math.round(k.avg_duration),
    revenue: r.revenue,
    payments: r.payments,
    customers: r.customers,
    conversionRate: k.visitors ? r.customers / k.visitors : 0,
    revenuePerVisitor: k.visitors ? r.revenue / k.visitors : 0,
  };
}

export interface ChartCustomer {
  /** Visitor id when the payment is linked to a visit, else the payment id (only used to pick an avatar). */
  id: string;
  visitor: string | null;
  name: string | null;
  amount: number;
}

/** Most customers listed per chart bucket; the rest are only counted. */
const CUSTOMERS_PER_BUCKET = 5;

/**
 * Top numbers + chart. `compare` adds the previous period's visitors per bucket; it costs one more scan of the
 * previous period's sessions, so it only runs when the dashboard shows that line.
 */
export async function overview(ctx: Ctx, opts: { compare?: boolean } = {}) {
  const { db, range, site } = ctx;
  const prevFrom = range.from - (range.to - range.from);
  const cur = sessionsWhere(ctx);
  const prev = sessionsWhere(ctx, prevFrom, range.from);
  const curPay = paymentsFrom(ctx);
  const prevPay = paymentsFrom(ctx, prevFrom, range.from);
  const sb = bucketSql('s.started_at', range.granularity, ctx.offset);
  const pb = bucketSql('p.ts', range.granularity, ctx.offset);
  const nb = bucketSql('n.ts', range.granularity, ctx.offset);
  const now = Date.now();
  const prevSeries = opts.compare
    ? [
        db
          .prepare(`SELECT ${sb} AS b, COUNT(DISTINCT s.visitor_id) AS visitors FROM sessions s WHERE ${prev.sql} GROUP BY b`)
          .bind(...prev.params),
      ]
    : [];

  const [k1, k0, r1, r0, online, ts, tr, cs, ns, m1, m0, ps] = await db.batch([
    db.prepare(KPI_SQL(cur.sql)).bind(...cur.params),
    db.prepare(KPI_SQL(prev.sql)).bind(...prev.params),
    db.prepare(REVENUE_SQL(curPay.sql)).bind(...curPay.params),
    db.prepare(REVENUE_SQL(prevPay.sql)).bind(...prevPay.params),
    db
      .prepare('SELECT COUNT(DISTINCT visitor_id) AS n FROM sessions WHERE site_id = ? AND started_at > ? AND last_seen_at > ?')
      .bind(site.id, now - 6 * 3_600_000, now - 5 * 60_000),
    db
      .prepare(
        `SELECT ${sb} AS b, COUNT(DISTINCT s.visitor_id) AS visitors, COUNT(*) AS sessions, SUM(s.pageviews) AS pageviews
         FROM sessions s WHERE ${cur.sql} GROUP BY b`,
      )
      .bind(...cur.params),
    db
      .prepare(
        `SELECT ${pb} AS b, SUM(p.amount) AS revenue, SUM(CASE WHEN p.kind = 'payment' THEN 1 ELSE 0 END) AS payments
         FROM ${curPay.sql} GROUP BY b`,
      )
      .bind(...curPay.params),
    // Who paid in each bucket, for the avatars on the chart. Payments are few next to sessions, so this is cheap.
    db
      .prepare(
        `SELECT ${pb} AS b, p.id, p.visitor_id, p.name, p.email, p.amount
         FROM ${curPay.sql} AND p.kind = 'payment' ORDER BY p.ts DESC LIMIT 2000`,
      )
      .bind(...curPay.params),
    db
      .prepare(`SELECT ${nb} AS b, n.id, n.ts, n.text, n.icon, n.url FROM chart_notes n WHERE n.site_id = ? AND n.ts >= ? AND n.ts < ? ORDER BY n.ts LIMIT 500`)
      .bind(site.id, range.from, range.to),
    mrrStatement(db, [site.id], now),
    mrrStatement(db, [site.id], range.from),
    ...prevSeries,
  ]);

  const customersBy = new Map<string, { list: ChartCustomer[]; count: number; seen: Set<string> }>();
  for (const r of cs.results as any[]) {
    const key = r.visitor_id ?? r.id;
    let g = customersBy.get(r.b);
    if (!g) customersBy.set(r.b, (g = { list: [], count: 0, seen: new Set() }));
    const known = g.list.find((x) => x.id === key);
    if (known) {
      known.amount += r.amount;
      continue;
    }
    if (g.seen.has(key)) continue;
    g.seen.add(key);
    g.count++;
    if (g.list.length < CUSTOMERS_PER_BUCKET) g.list.push({ id: key, visitor: r.visitor_id ?? null, name: r.name || r.email || null, amount: r.amount });
  }
  const notesBy = new Map<string, { id: string; ts: number; text: string; icon: string | null; url: string | null }[]>();
  for (const r of ns.results as any[]) {
    const list = notesBy.get(r.b) ?? [];
    list.push({ id: r.id, ts: r.ts, text: r.text, icon: r.icon, url: r.url });
    notesBy.set(r.b, list);
  }
  // The previous period lines up with this one bucket by bucket (day 1 with day 1...).
  const prevLabels = ps ? bucketLabels({ ...range, from: prevFrom, to: range.from }, ctx.offset) : [];
  const prevBy = new Map(((ps?.results ?? []) as any[]).map((r) => [r.b, r.visitors as number]));

  const visitorsBy = new Map((ts.results as any[]).map((r) => [r.b, r]));
  const revenueBy = new Map((tr.results as any[]).map((r) => [r.b, r]));
  const labels = bucketLabels(range, ctx.offset);
  const series = labels.map((b, i) => ({
    bucket: b,
    visitors: visitorsBy.get(b)?.visitors ?? 0,
    pageviews: visitorsBy.get(b)?.pageviews ?? 0,
    revenue: revenueBy.get(b)?.revenue ?? 0,
    payments: revenueBy.get(b)?.payments ?? 0,
    customers: customersBy.get(b)?.list ?? [],
    customerCount: customersBy.get(b)?.count ?? 0,
    notes: notesBy.get(b) ?? [],
    ...(ps ? { prevBucket: prevLabels[i] ?? null, prevVisitors: prevLabels[i] ? (prevBy.get(prevLabels[i]) ?? 0) : null } : {}),
  }));

  const mrrOf = (r: D1Result) => (r.results[0] as { mrr: number } | undefined)?.mrr ?? 0;

  return {
    range,
    currency: site.currency,
    decimals: currencyDecimals(site.currency),
    current: kpis(k1.results[0] as KpiRow, r1.results[0] as RevRow),
    previous: kpis(k0.results[0] as KpiRow, r0.results[0] as RevRow),
    online: (online.results[0] as { n: number }).n,
    // Right now, and when the period started. The whole site's: a subscription doesn't belong to a page or a country.
    mrr: hasFilters(ctx.filters) ? null : { current: mrrOf(m1), previous: mrrOf(m0) },
    series,
  };
}

/**
 * The overview for a dashboard request, with payments still in another currency converted first (recorded before
 * conversion existed, or while exchange rates were unreachable). There are almost never any, so the check runs
 * alongside the overview rather than ahead of it, and the overview is read again only when something changed.
 */
export async function convertedOverview(c: Context<AppEnv>) {
  const read = () => overview(makeCtx(c), { compare: c.req.query('compare') === '1' });
  const [converted, first] = await Promise.all([convertForeignPayments(c.env.DB, c.get('site')).catch(() => 0), read()]);
  return converted ? read() : first;
}

/** Session dimensions, keyed by the name the dashboard asks for. */
const SESSION_DIMS: Record<string, string> = {
  channel: 's.channel',
  source: 's.source',
  campaign: 's.utm_campaign',
  keyword: 's.utm_term',
  utm_source: 's.utm_source',
  utm_medium: 's.utm_medium',
  utm_content: 's.utm_content',
  ref: 's.ref',
  country: 's.country',
  region: 's.region',
  city: 's.city',
  browser: 's.browser',
  os: 's.os',
  device: 's.device',
  entry_page: 's.entry_page',
  exit_page: 's.exit_page',
  hostname: 's.hostname',
  referrer: 's.referrer',
};

/**
 * Dimensions read from events. Goals and exit links are a small share of events, so they have their own partial index
 * (events_actions); SQLite only uses it when the query repeats the index's condition word for word.
 */
const ACTIONS = "e.type IN ('goal', 'outbound')";
const EVENT_DIMS: Record<string, { label: string; where: string }> = {
  page: { label: 'e.path', where: "e.type = 'pageview'" },
  goal: { label: 'e.name', where: `e.type = 'goal' AND ${ACTIONS}` },
  exit_link: { label: 'e.name', where: `e.type = 'outbound' AND ${ACTIONS}` },
};

export interface BreakdownRow {
  label: string | null;
  visitors: number;
  pageviews?: number;
  revenue: number;
  customers: number;
  icon?: string | null;
  extra?: string | null;
}

export async function breakdown(ctx: Ctx, dim: string, limit = 100): Promise<BreakdownRow[]> {
  const { db } = ctx;
  const lim = Math.max(1, Math.min(500, limit));

  if (SESSION_DIMS[dim]) {
    const col = SESSION_DIMS[dim];
    const w = sessionsWhere(ctx);
    const pay = paymentsFrom(ctx);
    // Payments need the session columns even without filters.
    const payJoin = hasFilters(ctx.filters)
      ? pay
      : {
          sql: `payments p JOIN sessions s ON s.site_id = p.site_id AND s.id = p.session_id WHERE p.site_id = ? AND p.ts >= ? AND p.ts < ?`,
          params: pay.params,
        };
    const extraCol =
      dim === 'source' ? 'MAX(s.referrer_domain)' : dim === 'region' || dim === 'city' ? 'MAX(s.country)' : 'NULL';
    const [v, r] = await db.batch([
      db
        .prepare(
          `SELECT ${col} AS label, COUNT(DISTINCT s.visitor_id) AS visitors, SUM(s.pageviews) AS pageviews, ${extraCol} AS extra
           FROM sessions s WHERE ${w.sql} GROUP BY label ORDER BY visitors DESC LIMIT ${lim}`,
        )
        .bind(...w.params),
      db
        .prepare(
          `SELECT ${col} AS label, SUM(p.amount) AS revenue,
                  COUNT(DISTINCT CASE WHEN p.kind = 'payment' THEN COALESCE(p.visitor_id, p.id) END) AS customers
           FROM ${payJoin.sql} GROUP BY label`,
        )
        .bind(...payJoin.params),
    ]);
    return merge(v.results as any[], r.results as any[]);
  }

  // Pages count pageviews by path; goals and exit links count those events by name.
  const ev = EVENT_DIMS[dim];
  if (ev) {
    const f = filterSql(ctx.filters);
    const join = hasFilters(ctx.filters) ? 'JOIN sessions s ON s.site_id = e.site_id AND s.id = e.session_id' : '';
    const { from, to } = ctx.range;
    const [v, r] = await db.batch([
      db
        .prepare(
          `SELECT ${ev.label} AS label, COUNT(DISTINCT e.visitor_id) AS visitors, COUNT(*) AS pageviews
           FROM events e ${join} WHERE e.site_id = ? AND ${ev.where} AND e.ts >= ? AND e.ts < ?${f.sql}
           GROUP BY label ORDER BY visitors DESC LIMIT ${lim}`,
        )
        .bind(ctx.site.id, from, to, ...f.params),
      // Revenue from customers who viewed the page (or completed the goal) during the period. It starts from the few
      // who paid and looks up only their events: reading every event of the period and then keeping the payers' is
      // ~20 times the rows. CROSS JOIN and INDEXED BY pin that order, because D1 has no statistics to choose it from
      // and the wrong plan reads millions of rows.
      db
        .prepare(
          `WITH payers AS MATERIALIZED (
             SELECT visitor_id, SUM(amount) AS amount FROM payments
             WHERE site_id = ? AND ts >= ? AND ts < ? AND visitor_id IS NOT NULL GROUP BY visitor_id
           ), did AS MATERIALIZED (
             SELECT DISTINCT ${ev.label} AS label, b.visitor_id, b.amount
             FROM payers b
             CROSS JOIN sessions s INDEXED BY sessions_visitor
             CROSS JOIN events e INDEXED BY events_session
             WHERE s.site_id = ? AND s.visitor_id = b.visitor_id
               AND e.site_id = ? AND e.session_id = s.id AND e.visitor_id = b.visitor_id
               AND ${ev.where} AND e.ts >= ? AND e.ts < ?${f.sql}
           )
           SELECT label, SUM(amount) AS revenue, COUNT(*) AS customers FROM did GROUP BY label`,
        )
        .bind(ctx.site.id, from, to, ctx.site.id, ctx.site.id, from, to, ...f.params),
    ]);
    return merge(v.results as any[], r.results as any[]);
  }

  throw new Error(`unknown dimension ${dim}`);
}

function merge(visits: any[], revenue: any[]): BreakdownRow[] {
  const rev = new Map(revenue.map((r) => [r.label, r]));
  const rows: BreakdownRow[] = visits.map((v) => ({
    label: v.label,
    visitors: v.visitors,
    pageviews: v.pageviews ?? undefined,
    revenue: rev.get(v.label)?.revenue ?? 0,
    customers: rev.get(v.label)?.customers ?? 0,
    extra: v.extra ?? null,
  }));
  // Sources that made money but had no visits in this period (paid later) still show up.
  const seen = new Set(visits.map((v) => v.label));
  for (const r of revenue) if (!seen.has(r.label)) rows.push({ label: r.label, visitors: 0, revenue: r.revenue, customers: r.customers });
  return rows;
}

/** Customers in the period, with where they came from (the "Journey" tab). */
export async function customers(ctx: Ctx) {
  const { db, site, range } = ctx;
  const f = filterSql(ctx.filters);
  const join = hasFilters(ctx.filters) ? 'JOIN' : 'LEFT JOIN';
  const res = await db
    .prepare(
      `SELECT p.id, p.ts, p.amount, p.currency, p.original_amount, p.original_currency, p.renewal, p.matched_by, p.email AS pay_email, p.name AS pay_name, p.visitor_id, p.session_id,
              v.first_seen, v.name, v.email, v.user_id,
              s.source, s.channel, s.referrer_domain, s.utm_campaign, s.ref, s.country, s.city, s.device, s.os, s.browser, s.entry_page,
              (SELECT COUNT(*) FROM sessions s2 WHERE s2.site_id = p.site_id AND s2.visitor_id = p.visitor_id AND s2.started_at <= p.ts) AS visits
       FROM payments p
       LEFT JOIN visitors v ON v.site_id = p.site_id AND v.id = p.visitor_id
       ${join} sessions s ON s.site_id = p.site_id AND s.id = p.session_id
       WHERE p.site_id = ? AND p.kind = 'payment' AND p.ts >= ? AND p.ts < ?${f.sql}
       ORDER BY p.ts DESC LIMIT 200`,
    )
    .bind(site.id, range.from, range.to, ...f.params)
    .all();
  return res.results;
}

/** Recent visitors in the period (the "Users" tab). */
export async function visitors(ctx: Ctx) {
  const w = sessionsWhere(ctx);
  const res = await ctx.db
    .prepare(
      `SELECT t.*, v.name, v.email, v.user_id, v.first_seen,
              (SELECT COALESCE(SUM(amount), 0) FROM payments p WHERE p.site_id = t.site_id AND p.visitor_id = t.visitor_id) AS spent
       FROM (
         SELECT s.site_id, s.visitor_id, MAX(s.last_seen_at) AS last_seen, COUNT(*) AS sessions, SUM(s.pageviews) AS pageviews,
                SUM(s.duration) AS duration, s.source, s.referrer_domain, s.country, s.city, s.device, s.os, s.browser
         FROM sessions s WHERE ${w.sql} GROUP BY s.visitor_id ORDER BY last_seen DESC LIMIT 200
       ) t LEFT JOIN visitors v ON v.site_id = t.site_id AND v.id = t.visitor_id
       ORDER BY t.last_seen DESC`,
    )
    .bind(...w.params)
    .all();
  return res.results;
}

/** Everything one visitor did: visits, pages, clicks, payments. */
export async function visitorProfile(db: D1Database, site: Site, vid: string) {
  const [v, s, e, p] = await db.batch([
    db.prepare('SELECT * FROM visitors WHERE site_id = ? AND id = ?').bind(site.id, vid),
    db.prepare('SELECT * FROM sessions WHERE site_id = ? AND visitor_id = ? ORDER BY started_at DESC LIMIT 100').bind(site.id, vid),
    db
      .prepare('SELECT session_id, ts, type, name, path, props FROM events WHERE site_id = ? AND visitor_id = ? ORDER BY ts DESC LIMIT 1000')
      .bind(site.id, vid),
    db.prepare('SELECT * FROM payments WHERE site_id = ? AND visitor_id = ? ORDER BY ts DESC').bind(site.id, vid),
  ]);
  return {
    visitor: v.results[0] ?? null,
    sessions: s.results,
    events: e.results,
    payments: p.results,
    currency: site.currency,
    decimals: currencyDecimals(site.currency),
  };
}

export interface FunnelStep {
  type: 'page' | 'goal';
  value: string; // page paths support * wildcards, e.g. /blog/*
  label?: string;
}

/** Visitors who completed each step, in order, within the period. */
export async function funnel(ctx: Ctx, steps: FunnelStep[]) {
  if (!steps.length) return [];
  const f = filterSql(ctx.filters);
  const join = hasFilters(ctx.filters) ? 'JOIN sessions s ON s.site_id = e.site_id AND s.id = e.session_id' : '';
  const conds: string[] = [];
  const params: unknown[] = [];
  for (const st of steps) {
    if (st.type === 'goal') {
      conds.push(`(e.type = 'goal' AND e.name = ?)`);
      params.push(st.value);
    } else {
      conds.push(`(e.type = 'pageview' AND e.path GLOB ?)`);
      params.push(st.value);
    }
  }
  const rows = (
    await ctx.db
      .prepare(
        `SELECT e.visitor_id AS v, e.ts, e.type, e.name, e.path FROM events e ${join}
         WHERE e.site_id = ? AND e.ts >= ? AND e.ts < ? AND (${conds.join(' OR ')})${f.sql}
         ORDER BY e.ts LIMIT 100000`,
      )
      .bind(ctx.site.id, ctx.range.from, ctx.range.to, ...params, ...f.params)
      .all<{ v: string; ts: number; type: string; name: string | null; path: string }>()
  ).results;

  const matchers = steps.map((st) => {
    if (st.type === 'goal') return (r: (typeof rows)[0]) => r.type === 'goal' && r.name === st.value;
    const re = new RegExp('^' + st.value.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
    return (r: (typeof rows)[0]) => r.type === 'pageview' && re.test(r.path);
  });
  const progress = new Map<string, number>();
  for (const r of rows) {
    const at = progress.get(r.v) ?? 0;
    if (at < steps.length && matchers[at](r)) progress.set(r.v, at + 1);
  }
  const counts = steps.map(() => 0);
  for (const reached of progress.values()) for (let i = 0; i < reached; i++) counts[i]++;
  return steps.map((st, i) => ({ ...st, visitors: counts[i] }));
}

/** Everything the live globe needs: who is on the site right now, and what happened in the last 30 minutes. */
export async function realtime(db: D1Database, site: Site, now = Date.now()) {
  const ACTIVE_MS = 5 * 60_000;
  const FEED_MS = 30 * 60_000;
  const [visitors, events, payments] = await db.batch([
    db
      .prepare(
        `SELECT s.visitor_id, s.id AS session_id, s.lat, s.lon, s.country, s.region, s.city, s.device, s.browser, s.os,
                s.source, s.referrer_domain, s.exit_page AS page, s.started_at, s.last_seen_at, s.pageviews,
                v.name, v.email,
                (SELECT COALESCE(SUM(amount), 0) FROM payments p WHERE p.site_id = s.site_id AND p.visitor_id = s.visitor_id) AS spent
         FROM sessions s LEFT JOIN visitors v ON v.site_id = s.site_id AND v.id = s.visitor_id
         WHERE s.site_id = ? AND s.started_at > ? AND s.last_seen_at > ?
         ORDER BY s.last_seen_at DESC LIMIT 500`,
      )
      .bind(site.id, now - 6 * 3_600_000, now - ACTIVE_MS),
    db
      .prepare(
        `SELECT e.id, e.ts, e.type, e.name, e.path, e.visitor_id, s.country, s.lat, s.lon, v.name AS vname, v.email AS vemail
         FROM events e
         LEFT JOIN sessions s ON s.site_id = e.site_id AND s.id = e.session_id
         LEFT JOIN visitors v ON v.site_id = e.site_id AND v.id = e.visitor_id
         WHERE e.site_id = ? AND e.ts > ? AND e.type IN ('pageview', 'goal')
         ORDER BY e.ts DESC LIMIT 100`,
      )
      .bind(site.id, now - FEED_MS),
    db
      .prepare(
        `SELECT p.id, p.ts, p.amount, p.kind, p.visitor_id, p.name, p.email, s.country, s.lat, s.lon
         FROM payments p LEFT JOIN sessions s ON s.site_id = p.site_id AND s.id = p.session_id
         WHERE p.site_id = ? AND p.ts > ?
         ORDER BY p.ts DESC LIMIT 50`,
      )
      .bind(site.id, now - FEED_MS),
  ]);

  // One marker per visitor (their most recent visit).
  const seen = new Set<string>();
  const active = (visitors.results as any[]).filter((v) => !seen.has(v.visitor_id) && seen.add(v.visitor_id));

  const feed = [
    ...(events.results as any[]).map((e) => ({
      id: `e${e.id}`,
      ts: e.ts,
      type: e.type as 'pageview' | 'goal',
      label: e.type === 'goal' ? e.name : e.path,
      visitor_id: e.visitor_id,
      name: e.vname ?? e.vemail ?? null,
      country: e.country,
      lat: e.lat,
      lon: e.lon,
    })),
    ...(payments.results as any[]).map((p) => ({
      id: `p${p.id}`,
      ts: p.ts,
      type: (p.kind === 'refund' ? 'refund' : 'payment') as 'payment' | 'refund',
      amount: p.amount,
      visitor_id: p.visitor_id,
      name: p.name ?? p.email ?? null,
      country: p.country,
      lat: p.lat,
      lon: p.lon,
    })),
  ].sort((a, b) => b.ts - a.ts);

  return { now, currency: site.currency, decimals: currencyDecimals(site.currency), domain: site.domain, visitors: active, feed };
}

/** Sparkline sizes for the all-websites view: [range, bucket count]. Rolling windows, so no timezone maths. */
const SPARK_PERIODS: Record<string, [number, number]> = {
  '24h': [86_400_000, 24],
  '7d': [7 * 86_400_000, 28],
  '30d': [30 * 86_400_000, 30],
  '90d': [90 * 86_400_000, 45],
};

export interface SiteSpark {
  id: string;
  visitors: number;
  revenue: number;
  /** The same totals over the equal span just before, for the change shown on the websites page. Left out with `withPrev` false. */
  prevVisitors?: number;
  prevRevenue?: number;
  /** Monthly recurring revenue right now, whatever the period. */
  mrr: number;
  online: number;
  series: { visitors: number; revenue: number }[];
}

/** Totals and a small visitors/revenue series for every site the user can see, in one round trip. */
/**
 * `withPrev` false skips the previous span (two more scans): the websites page asks for it when it opens or the period
 * changes, and its minute-by-minute refresh keeps the change it already shows.
 */
export async function sparklines(db: D1Database, siteIds: string[], period: string, now = Date.now(), withPrev = true): Promise<SiteSpark[]> {
  if (!siteIds.length) return [];
  // D1 allows 100 bound parameters per statement.
  if (siteIds.length > 90) {
    const chunks = [];
    for (let i = 0; i < siteIds.length; i += 90) chunks.push(sparklines(db, siteIds.slice(i, i + 90), period, now, withPrev));
    return (await Promise.all(chunks)).flat();
  }
  const [span, n] = SPARK_PERIODS[period] ?? SPARK_PERIODS['30d'];
  const width = span / n;
  const from = now - span;
  const ids = siteIds.map(() => '?').join(', ');
  const bucket = (col: string) => `MIN(${n - 1}, CAST((${col} - ${from}) / ${width} AS INTEGER))`;

  const [totals, pay, online, vs, rs, recurring, prevTotals, prevPay] = await db.batch([
    db
      .prepare(`SELECT site_id, COUNT(DISTINCT visitor_id) AS v FROM sessions WHERE site_id IN (${ids}) AND started_at >= ? GROUP BY site_id`)
      .bind(...siteIds, from),
    db.prepare(`SELECT site_id, SUM(amount) AS r FROM payments WHERE site_id IN (${ids}) AND ts >= ? GROUP BY site_id`).bind(...siteIds, from),
    db
      .prepare(
        `SELECT site_id, COUNT(DISTINCT visitor_id) AS n FROM sessions
         WHERE site_id IN (${ids}) AND started_at > ? AND last_seen_at > ? GROUP BY site_id`,
      )
      .bind(...siteIds, now - 6 * 3_600_000, now - 5 * 60_000),
    db
      .prepare(
        `SELECT site_id, ${bucket('started_at')} AS b, COUNT(DISTINCT visitor_id) AS v FROM sessions
         WHERE site_id IN (${ids}) AND started_at >= ? GROUP BY site_id, b`,
      )
      .bind(...siteIds, from),
    db
      .prepare(`SELECT site_id, ${bucket('ts')} AS b, SUM(amount) AS r FROM payments WHERE site_id IN (${ids}) AND ts >= ? GROUP BY site_id, b`)
      .bind(...siteIds, from),
    mrrStatement(db, siteIds, now),
    ...(withPrev
      ? [
          db
            .prepare(`SELECT site_id, COUNT(DISTINCT visitor_id) AS v FROM sessions WHERE site_id IN (${ids}) AND started_at >= ? AND started_at < ? GROUP BY site_id`)
            .bind(...siteIds, from - span, from),
          db
            .prepare(`SELECT site_id, SUM(amount) AS r FROM payments WHERE site_id IN (${ids}) AND ts >= ? AND ts < ? GROUP BY site_id`)
            .bind(...siteIds, from - span, from),
        ]
      : []),
  ]);

  const byId = (rows: unknown[], field: string) => new Map((rows as any[]).map((r) => [r.site_id, r[field] as number]));
  const v = byId(totals.results, 'v');
  const r = byId(pay.results, 'r');
  const o = byId(online.results, 'n');
  const m = byId(recurring.results, 'mrr');
  const pv = prevTotals && byId(prevTotals.results, 'v');
  const pr = prevPay && byId(prevPay.results, 'r');
  const out = new Map(
    siteIds.map((id) => [
      id,
      { id, visitors: v.get(id) ?? 0, revenue: r.get(id) ?? 0, ...(pv && pr && { prevVisitors: pv.get(id) ?? 0, prevRevenue: pr.get(id) ?? 0 }), mrr: m.get(id) ?? 0, online: o.get(id) ?? 0, series: Array.from({ length: n }, () => ({ visitors: 0, revenue: 0 })) },
    ]),
  );
  for (const row of vs.results as any[]) out.get(row.site_id)!.series[row.b].visitors = row.v;
  for (const row of rs.results as any[]) out.get(row.site_id)!.series[row.b].revenue = row.r;
  return [...out.values()];
}
