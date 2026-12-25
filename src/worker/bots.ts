import type { Context } from 'hono';
import { getSite, type AppEnv, type Site } from './env';
import { siteOwnerActive } from './auth';
import { belongsTo, normalizePath } from './collect';
import { isBot } from './lib/ua';
import { bucketLabels, bucketSql, tzOffset, resolveRange } from './lib/time';

/** Largest accepted body: 100 reports of a long URL and user agent. */
export const MAX_BODY = 256 * 1024;

/** User-agent claims only; this does not verify crawler ownership.
 * OpenAI: https://developers.openai.com/api/docs/bots
 * Anthropic: https://privacy.claude.com/en/articles/8896518
 * Meta: https://developers.facebook.com/docs/sharing/webmasters/web-crawlers
 */
export function classifyBot(ua: string): { bot: string; category: string } | null {
  const rules: [RegExp, string, string][] = [
    [/ChatGPT-User/i, 'ChatGPT-User', 'AI assistant'],
    [/Claude-User/i, 'Claude-User', 'AI assistant'],
    [/Perplexity-User/i, 'Perplexity-User', 'AI assistant'],
    [/Meta-ExternalFetcher/i, 'Meta-ExternalFetcher', 'AI assistant'],
    [/MistralAI-User/i, 'MistralAI-User', 'AI assistant'],
    [/DuckAssistBot/i, 'DuckAssistBot', 'AI assistant'],
    [/GPTBot/i, 'GPTBot', 'AI training'],
    [/ClaudeBot/i, 'ClaudeBot', 'AI training'],
    [/Bytespider/i, 'Bytespider', 'AI training'],
    [/Meta-ExternalAgent/i, 'Meta-ExternalAgent', 'AI training'],
    [/FacebookBot/i, 'FacebookBot', 'AI training'],
    [/CCBot/i, 'CCBot', 'AI training'],
    [/OAI-SearchBot/i, 'OAI-SearchBot', 'AI search'],
    [/Claude-SearchBot/i, 'Claude-SearchBot', 'AI search'],
    [/PerplexityBot/i, 'PerplexityBot', 'AI search'],
    [/Amazonbot/i, 'Amazonbot', 'AI search'],
    [/Googlebot/i, 'Googlebot', 'Search engine'],
    [/bingbot/i, 'Bingbot', 'Search engine'],
    [/DuckDuckBot/i, 'DuckDuckBot', 'Search engine'],
    [/Baiduspider/i, 'Baiduspider', 'Search engine'],
    [/YandexBot/i, 'YandexBot', 'Search engine'],
    [/Applebot/i, 'Applebot', 'Search engine'],
    [/PetalBot/i, 'PetalBot', 'Search engine'],
    [/facebookexternalhit|Twitterbot|LinkedInBot|Slackbot|Discordbot|TelegramBot|WhatsApp/i, 'Link preview', 'Preview'],
    [/AhrefsBot|SemrushBot|MJ12bot|DotBot/i, 'SEO crawler', 'SEO'],
  ];
  const rule = rules.find(([re]) => re.test(ua));
  if (rule) return { bot: rule[1], category: rule[2] };
  return ua && isBot(ua) ? { bot: 'Other bot', category: 'Other' } : null;
}

/** Most reports one request may carry (see collectBot). */
const MAX_BATCH = 100;
/** Counts older than this are deleted, now and then, as reports come in. */
const RETENTION_MS = 400 * 86_400_000;
/** Counter granularity. 15 minutes, so day boundaries in every time zone (+5:30, +5:45...) fall on a slot edge. */
const SLOT = 15 * 60_000;

/**
 * POST /api/v1/bots with the site API key. Body: one report `{ url, user_agent }`, or up to 100 as `{ hits: [...] }`.
 * Each crawler request adds 1 to a 15-minute counter for (bot, page), so storage and dashboard reads grow with the
 * number of distinct pages crawled, not with the number of requests. Counts stay exact. Sending reports in batches
 * also merges repeated (bot, page) pairs into one database write.
 */
export async function collectBot(c: Context<AppEnv>) {
  const key = /^Bearer\s+(.+)$/i.exec(c.req.header('authorization') ?? '')?.[1];
  if (!key) return c.json({ error: 'Invalid API key' }, 401);
  const keyed = await c.env.DB.prepare('SELECT id FROM sites WHERE api_key = ?').bind(key).first<Pick<Site, 'id'>>();
  if (!keyed) return c.json({ error: 'Invalid API key' }, 401);
  const site = await getSite(c.env.DB, keyed.id);
  if (!site || !siteOwnerActive(c.env, site)) return c.body(null, 202);
  const raw = await c.req.text();
  if (raw.length > MAX_BODY) return c.json({ error: 'Payload too large' }, 413);
  let b: { url?: unknown; user_agent?: unknown; hits?: unknown };
  try { b = JSON.parse(raw); } catch { return c.json({ error: 'Invalid JSON' }, 400); }
  if (!b || typeof b !== 'object') return c.json({ error: 'Expected url and user_agent strings' }, 400);
  const reports: unknown[] = Array.isArray(b.hits) ? b.hits : [b];
  if (!reports.length || reports.length > MAX_BATCH) return c.json({ error: `Send 1 to ${MAX_BATCH} hits per request` }, 400);

  const now = Date.now();
  const slot = Math.floor(now / SLOT) * SLOT;
  const counts = new Map<string, { bot: string; category: string; hostname: string; path: string; n: number }>();
  for (const r of reports as { url?: unknown; user_agent?: unknown }[]) {
    if (!r || typeof r.url !== 'string' || typeof r.user_agent !== 'string' || r.user_agent.length > 1024)
      return c.json({ error: 'Expected url and user_agent strings' }, 400);
    let url: URL;
    try { url = new URL(r.url); } catch { return c.json({ error: 'Invalid URL' }, 400); }
    if (!/^https?:$/.test(url.protocol) || !belongsTo(url.hostname, site.domain))
      return c.json({ error: 'URL must belong to this site' }, 403);
    const bot = classifyBot(r.user_agent);
    if (!bot) continue;
    const path = normalizePath(url.pathname);
    const k = `${bot.bot}\n${url.hostname}\n${path}`;
    const cur = counts.get(k);
    if (cur) cur.n++;
    else counts.set(k, { ...bot, hostname: url.hostname, path, n: 1 });
  }
  if (!counts.size) return c.body(null, 202);

  const db = c.env.DB;
  const stmts = [...counts.values()].map((h) =>
    db
      .prepare(
        `INSERT INTO bot_hits (site_id, slot, bot, hostname, path, category, requests, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (site_id, slot, bot, hostname, path) DO UPDATE SET requests = requests + excluded.requests, last_seen = excluded.last_seen`,
      )
      .bind(site.id, slot, h.bot, h.hostname, h.path, h.category, h.n, now),
  );
  // About once in 200 reports, drop this site's counts past the retention window (an index range, so cheap).
  if (Math.random() < 0.005) stmts.push(db.prepare('DELETE FROM bot_hits WHERE site_id = ? AND slot < ?').bind(site.id, now - RETENTION_MS));
  await db.batch(stmts);
  return c.body(null, 202);
}

/** Crawler groups, as the dashboard tabs and the MCP tool name them. */
export const BOT_GROUPS: Readonly<Record<string, string[]>> = {
  answers: ['AI assistant'], indexing: ['AI search', 'Search engine'], training: ['AI training'], other: ['Other', 'SEO', 'Preview'],
};

export class BotFilterError extends Error {}

/** WHERE clause over bot_hits for a site, range and optional bot/page/group filters. */
export function botWhere(site: Site, range: { from: number; to: number }, f: { bots?: unknown; pages?: unknown; group?: string }) {
  // A rolling range (24h) starts mid-slot: include that slot, so the window never loses requests.
  let where = 'site_id = ? AND slot >= ? AND slot < ?';
  const params: (string | number)[] = [site.id, Math.floor(range.from / SLOT) * SLOT, range.to];
  for (const [values, column] of [[f.bots, 'bot'], [f.pages, 'path']] as const) {
    if (values === undefined) continue;
    if (!Array.isArray(values) || values.length > 100 || values.some(v => typeof v !== 'string' || v.length > 500))
      throw new BotFilterError('Invalid bot filters');
    if (!values.length) where += ' AND 0';
    else {
      where += ` AND ${column} IN (SELECT value FROM json_each(?))`;
      params.push(JSON.stringify(values));
    }
  }
  if (f.group) {
    if (!Object.hasOwn(BOT_GROUPS, f.group)) throw new BotFilterError('Invalid bot category');
    where += ` AND category IN (${BOT_GROUPS[f.group].map(() => '?').join(',')})`;
    params.push(...BOT_GROUPS[f.group]);
  }
  return { where, params };
}

/** A compact crawler summary for the MCP tool: totals, top bots and pages, a per-bucket trend, latest crawls. */
export async function botSummary(db: D1Database, site: Site, q: { period?: string; from?: string; to?: string; granularity?: string },
  f: { bots?: unknown; pages?: unknown; group?: string }, limit: number) {
  const range = resolveRange(q, site.timezone, site.created_at);
  const { where, params } = botWhere(site, range, f);
  const offset = tzOffset(site.timezone, range.to);
  const bucket = bucketSql('slot', range.granularity, offset);
  const [total, bots, pages, trend, recent] = await db.batch([
    db.prepare(`SELECT COALESCE(SUM(requests), 0) AS requests, COUNT(DISTINCT bot) AS bots, COUNT(DISTINCT path) AS pages FROM bot_hits WHERE ${where}`).bind(...params),
    db.prepare(`SELECT bot, category, SUM(requests) AS requests, COUNT(DISTINCT path) AS pages FROM bot_hits WHERE ${where} GROUP BY bot, category ORDER BY requests DESC, bot LIMIT ?`).bind(...params, limit),
    db.prepare(`SELECT hostname, path, SUM(requests) AS requests, COUNT(DISTINCT bot) AS bots FROM bot_hits WHERE ${where} GROUP BY hostname, path ORDER BY requests DESC, path LIMIT ?`).bind(...params, limit),
    db.prepare(`SELECT ${bucket} AS bucket, SUM(requests) AS requests FROM bot_hits WHERE ${where} GROUP BY bucket`).bind(...params),
    db.prepare(`SELECT MAX(last_seen) AS last_seen, bot, hostname, path FROM bot_hits WHERE ${where} GROUP BY bot, hostname, path ORDER BY last_seen DESC LIMIT 10`).bind(...params),
  ]);
  const by = new Map((trend.results as { bucket: string; requests: number }[]).map(r => [r.bucket, r.requests]));
  return {
    range,
    total: total.results[0] as { requests: number; bots: number; pages: number },
    bots: bots.results, pages: pages.results, recent: recent.results,
    trend: bucketLabels(range, offset).map(b => ({ bucket: b, requests: by.get(b) ?? 0 })),
  };
}

export async function botStats(c: Context<AppEnv>) {
  const site = c.get('site');
  const range = resolveRange(c.req.query(), site.timezone, site.created_at);
  let where: string, params: (string | number)[];
  try {
    const parse = (raw: string | undefined) => (raw === undefined ? undefined : JSON.parse(raw));
    ({ where, params } = botWhere(site, range, {
      bots: parse(c.req.query('bot_names')), pages: parse(c.req.query('page_paths')), group: c.req.query('bot_group') || undefined,
    }));
  } catch (e) {
    return c.json({ error: e instanceof BotFilterError ? e.message : 'Invalid bot filters' }, 400);
  }
  const offset = tzOffset(site.timezone, range.to);
  const bucket = bucketSql('slot', range.granularity, offset);
  // D1 bills every row a query reads, so the range is scanned three times instead of once per section. Lists are cut
  // to size in SQL, not here: sending every row to the Worker would run out of CPU time (10 ms on the free plan).
  const [lists, traffic] = await c.env.DB.batch([
    c.env.DB.prepare(
      `WITH g AS MATERIALIZED (SELECT hostname, path, bot, category, SUM(requests) AS requests, MAX(last_seen) AS ts FROM bot_hits WHERE ${where}
         GROUP BY hostname, path, bot, category)
       SELECT * FROM (SELECT 'pages' AS list, NULL AS hostname, path, NULL AS bot, NULL AS category, SUM(requests) AS requests, NULL AS ts FROM g
         GROUP BY path ORDER BY requests DESC, path LIMIT 100)
       UNION ALL SELECT * FROM (SELECT 'recent', hostname, path, bot, category, requests, ts FROM g ORDER BY ts DESC LIMIT 30)
       UNION ALL SELECT * FROM (SELECT 'pageBots', hostname, path, bot, category, requests, NULL FROM g
         ORDER BY requests DESC, path, bot, hostname LIMIT 1000)`,
    ).bind(...params),
    c.env.DB.prepare(`SELECT ${bucket} AS bucket, bot, category, SUM(requests) AS requests FROM bot_hits WHERE ${where} GROUP BY bucket, bot, category ORDER BY bucket`).bind(...params),
  ]);
  const rows = lists.results as ListRow[];
  const pages = rows.filter(r => r.list === 'pages').map(({ path, requests }) => ({ path, requests }));
  const recent = rows.filter(r => r.list === 'recent').map(({ list, ...r }) => r);
  const pageBots = rows.filter(r => r.list === 'pageBots').map(({ list, ts, ...r }) => r);
  const pageTraffic = pages.length
    ? (await c.env.DB.prepare(
        `SELECT ${bucket} AS bucket, path, SUM(requests) AS requests FROM bot_hits WHERE ${where}
         AND path IN (SELECT value FROM json_each(?)) GROUP BY bucket, path ORDER BY bucket`,
      ).bind(...params, JSON.stringify(pages.map(p => p.path))).all()).results
    : [];
  // Totals per bot are the traffic rows added up. There are only a few dozen bot labels (classifyBot).
  const bots = new Map<string, { bot: string; category: string; requests: number }>();
  for (const r of traffic.results as { bot: string; category: string; requests: number }[]) {
    const k = `${r.bot}\n${r.category}`;
    const cur = bots.get(k);
    if (cur) cur.requests += r.requests;
    else bots.set(k, { bot: r.bot, category: r.category, requests: r.requests });
  }
  const byBot = [...bots.values()].sort((a, b) => b.requests - a.requests || (a.bot < b.bot ? -1 : 1));
  return c.json({
    range, labels: bucketLabels(range, offset), pageTraffic, traffic: traffic.results, pageBots,
    total: { requests: byBot.reduce((n, r) => n + r.requests, 0), bots: new Set(byBot.map(r => r.bot)).size },
    bots: byBot, pages, recent,
  });
}

type ListRow = { list: 'pages' | 'recent' | 'pageBots'; hostname: string | null; path: string; bot: string | null; category: string | null; requests: number; ts: number | null };
