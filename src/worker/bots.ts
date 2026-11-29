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
 */
export function classifyBot(ua: string): { bot: string; category: string } | null {
  const rules: [RegExp, string, string][] = [
    [/ChatGPT-User/i, 'ChatGPT-User', 'AI assistant'],
    [/Claude-User/i, 'Claude-User', 'AI assistant'],
    [/Perplexity-User/i, 'Perplexity-User', 'AI assistant'],
    [/GPTBot/i, 'GPTBot', 'AI training'],
    [/ClaudeBot/i, 'ClaudeBot', 'AI training'],
    [/Bytespider/i, 'Bytespider', 'AI training'],
    [/OAI-SearchBot/i, 'OAI-SearchBot', 'AI search'],
    [/Claude-SearchBot/i, 'Claude-SearchBot', 'AI search'],
    [/PerplexityBot/i, 'PerplexityBot', 'AI search'],
    [/Googlebot/i, 'Googlebot', 'Search engine'],
    [/bingbot/i, 'Bingbot', 'Search engine'],
    [/DuckDuckBot/i, 'DuckDuckBot', 'Search engine'],
    [/Baiduspider/i, 'Baiduspider', 'Search engine'],
    [/YandexBot/i, 'YandexBot', 'Search engine'],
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

export async function botStats(c: Context<AppEnv>) {
  const site = c.get('site');
  const range = resolveRange(c.req.query(), site.timezone, site.created_at);
  // A rolling range (24h) starts mid-slot: include that slot, so the window never loses requests.
  let where = 'site_id = ? AND slot >= ? AND slot < ?';
  const params: (string | number)[] = [site.id, Math.floor(range.from / SLOT) * SLOT, range.to];
  for (const [query, column] of [['bot_names', 'bot'], ['page_paths', 'path']] as const) {
    const raw = c.req.query(query);
    if (raw === undefined) continue;
    let values: unknown;
    try { values = JSON.parse(raw); } catch { return c.json({ error: 'Invalid bot filters' }, 400); }
    if (!Array.isArray(values) || values.length > 100 || values.some(v => typeof v !== 'string' || v.length > 500))
      return c.json({ error: 'Invalid bot filters' }, 400);
    if (!values.length) where += ' AND 0';
    else {
      where += ` AND ${column} IN (SELECT value FROM json_each(?))`;
      params.push(JSON.stringify(values));
    }
  }
  const categories: Record<string, string[]> = {
    answers: ['AI assistant'], indexing: ['AI search', 'Search engine'], training: ['AI training'], other: ['Other', 'SEO', 'Preview'],
  };
  const category = c.req.query('bot_group');
  if (category) {
    if (!Object.hasOwn(categories, category)) return c.json({ error: 'Invalid bot category' }, 400);
    where += ` AND category IN (${categories[category].map(() => '?').join(',')})`;
    params.push(...categories[category]);
  }
  const offset = tzOffset(site.timezone, range.to);
  const bucket = bucketSql('slot', range.granularity, offset);
  const [total, bots, pages, recent, traffic, pageBots, pageTraffic] = await c.env.DB.batch([
    c.env.DB.prepare(`SELECT COALESCE(SUM(requests), 0) AS requests, COUNT(DISTINCT bot) AS bots FROM bot_hits WHERE ${where}`).bind(...params),
    c.env.DB.prepare(`SELECT bot, category, SUM(requests) AS requests FROM bot_hits WHERE ${where} GROUP BY bot, category ORDER BY requests DESC, bot LIMIT 100`).bind(...params),
    c.env.DB.prepare(`SELECT path, SUM(requests) AS requests FROM bot_hits WHERE ${where} GROUP BY path ORDER BY requests DESC, path LIMIT 100`).bind(...params),
    c.env.DB.prepare(`SELECT MAX(last_seen) AS ts, bot, category, hostname, path, SUM(requests) AS requests FROM bot_hits WHERE ${where}
      GROUP BY bot, category, hostname, path ORDER BY ts DESC LIMIT 30`).bind(...params),
    c.env.DB.prepare(`SELECT ${bucket} AS bucket, bot, category, SUM(requests) AS requests FROM bot_hits WHERE ${where} GROUP BY bucket, bot, category ORDER BY bucket`).bind(...params),
    c.env.DB.prepare(`SELECT hostname, path, bot, category, SUM(requests) AS requests FROM bot_hits WHERE ${where} GROUP BY hostname, path, bot, category ORDER BY requests DESC LIMIT 1000`).bind(...params),
    c.env.DB.prepare(`SELECT ${bucket} AS bucket, path, SUM(requests) AS requests FROM bot_hits WHERE ${where}
      AND path IN (SELECT path FROM bot_hits WHERE ${where} GROUP BY path ORDER BY SUM(requests) DESC, path LIMIT 100)
      GROUP BY bucket, path ORDER BY bucket`).bind(...params, ...params),
  ]);
  const labels = bucketLabels(range, offset);
  return c.json({ range, labels, pageTraffic: pageTraffic.results, traffic: traffic.results, pageBots: pageBots.results,
    total: total.results[0], bots: bots.results, pages: pages.results, recent: recent.results });
}
