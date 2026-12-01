import { Hono, type Context, type Next } from 'hono';
import { currencyDecimals } from '../shared/currency';
import { isAdminEmail, isHosted, requireUser } from './auth';
import type { AppEnv, Env } from './env';
import { sha256Hex } from './lib/crypto';
import {
  fromB64url,
  generateVapidKeys,
  importVapidKeys,
  isP256Point,
  isPushEndpoint,
  sendPush,
  type PushResult,
  type VapidKeys,
} from './lib/webpush';

/** What a device can choose to hear about. */
export const PUSH_EVENTS = ['payment', 'renewal', 'refund'] as const;
export type PushEvent = (typeof PUSH_EVENTS)[number];

/** A subscription stops being tried after this many failed deliveries in a row. */
const MAX_FAILURES = 5;
/** Outbox rows older than this are dropped instead of announced (a payment from an hour ago isn't news). */
const STALE_MS = 3600_000;
const BATCH = 50;

export interface PushMessage {
  title: string;
  body: string;
  url: string;
  tag: string;
}

interface SubscriptionRow {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  label: string | null;
  events: string;
  muted_sites: string | null;
  created_at: number;
  last_ok_at: number | null;
  failures: number;
}

export interface PaymentRow {
  id: string;
  site_id: string;
  amount: number;
  currency: string;
  kind: string;
  renewal: number;
  name: string | null;
  email: string | null;
  site_name: string;
  owner_id: string | null;
  source: string | null;
  utm_campaign: string | null;
}

// ---------- keys

let keysPromise: Promise<VapidKeys> | null = null;

/** The instance's VAPID keys, created the first time anyone needs them. */
export function vapidKeys(db: D1Database): Promise<VapidKeys> {
  keysPromise ??= (async () => {
    let row = await db.prepare('SELECT public_key, private_jwk FROM push_keys WHERE id = 1').first<{ public_key: string; private_jwk: string }>();
    if (!row) {
      const fresh = await generateVapidKeys();
      // Two isolates may race here: the first insert wins and both read it back.
      await db.prepare('INSERT OR IGNORE INTO push_keys (id, public_key, private_jwk) VALUES (1, ?, ?)').bind(fresh.publicKey, fresh.privateJwk).run();
      row = await db.prepare('SELECT public_key, private_jwk FROM push_keys WHERE id = 1').first<{ public_key: string; private_jwk: string }>();
    }
    return importVapidKeys(row!.public_key, row!.private_jwk);
  })().catch((e) => {
    keysPromise = null;
    throw e;
  });
  return keysPromise;
}

/** The contact push services see in the VAPID token (they may use it if the instance misbehaves). */
function vapidSubject(env: Env, origin: string) {
  if (env.SUPPORT_EMAIL) return `mailto:${env.SUPPORT_EMAIL}`;
  return origin.startsWith('https://') ? origin : 'mailto:minilytics@localhost';
}

// ---------- messages

export function paymentEvent(p: Pick<PaymentRow, 'kind' | 'amount' | 'renewal'>): PushEvent {
  if (p.kind === 'refund' || p.amount < 0) return 'refund';
  return p.renewal ? 'renewal' : 'payment';
}

export function formatMoney(minor: number, currency: string) {
  const amount = minor / 10 ** currencyDecimals(currency);
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency, signDisplay: 'exceptZero' }).format(amount);
  } catch {
    return `${amount > 0 ? '+' : ''}${amount} ${currency}`;
  }
}

export function paymentMessage(p: PaymentRow): PushMessage {
  const event = paymentEvent(p);
  const money = formatMoney(p.amount, p.currency);
  const title =
    event === 'refund' ? `↩️ Refund ${money} · ${p.site_name}` : event === 'renewal' ? `🔁 Renewal ${money} · ${p.site_name}` : `💰 ${money} · ${p.site_name}`;
  const who = p.name || p.email || 'Someone';
  let from = 'source unknown';
  if (p.source) from = p.source === 'Direct/None' ? 'direct visit' : `via ${p.source}`;
  if (p.utm_campaign) from += ` (${p.utm_campaign})`;
  return { title, body: `${who} · ${from}`, url: `/site/${p.site_id}`, tag: `payment-${p.id}` };
}

// ---------- who hears about a payment

/** The same rule as siteAccessSql: owners see their sites, admins also see sites with no owner. */
export function canReceive(env: Env, sub: { user_id: string; user_email?: string | null }, ownerId: string | null): boolean {
  if (!isHosted(env)) return sub.user_id === 'admin';
  if (ownerId) return sub.user_id === ownerId;
  return isAdminEmail(env, sub.user_email);
}

export function wants(sub: Pick<SubscriptionRow, 'events' | 'muted_sites'>, event: PushEvent, siteId: string): boolean {
  if (!sub.events.split(',').includes(event)) return false;
  return !parseMuted(sub.muted_sites).includes(siteId);
}

function parseMuted(value: string | null): string[] {
  try {
    const list = JSON.parse(value ?? '[]');
    return Array.isArray(list) ? list.filter((s) => typeof s === 'string') : [];
  } catch {
    return [];
  }
}

// ---------- delivery

async function recordResults(db: D1Database, results: Map<string, PushResult>) {
  const now = Date.now();
  const stmts: D1PreparedStatement[] = [];
  for (const [id, result] of results) {
    if (result === 'gone') stmts.push(db.prepare('DELETE FROM push_subscriptions WHERE id = ?').bind(id));
    else if (result === 'ok') stmts.push(db.prepare('UPDATE push_subscriptions SET last_ok_at = ?, failures = 0 WHERE id = ?').bind(now, id));
    else stmts.push(db.prepare('UPDATE push_subscriptions SET failures = failures + 1 WHERE id = ?').bind(id));
  }
  if (!stmts.length) return;
  stmts.push(db.prepare('DELETE FROM push_subscriptions WHERE failures >= ?').bind(MAX_FAILURES));
  await db.batch(stmts);
}

/** Merge per-message results into one per subscription: one success is enough to keep it healthy. */
function merge(results: Map<string, PushResult>, id: string, r: PushResult) {
  const prev = results.get(id);
  if (prev === 'ok' || prev === 'gone') return;
  if (!prev || r !== 'retry') results.set(id, r);
}

/**
 * Announce the payments waiting in the outbox. Rows are claimed with DELETE … RETURNING,
 * so two concurrent flushes never send the same payment twice.
 */
export async function flushPush(env: Env, origin: string): Promise<number> {
  const db = env.DB;
  const claimed = await db
    .prepare(
      `DELETE FROM push_outbox WHERE payment_id IN (SELECT payment_id FROM push_outbox ORDER BY created_at LIMIT ${BATCH})
       RETURNING payment_id, created_at`,
    )
    .all<{ payment_id: string; created_at: number }>();
  const ids = claimed.results.filter((r) => r.created_at > Date.now() - STALE_MS).map((r) => r.payment_id);
  if (!ids.length) return 0;

  const [payments, subs] = await Promise.all([
    db
      .prepare(
        `SELECT p.id, p.site_id, p.amount, p.currency, p.kind, p.renewal, p.name, p.email,
                s.name AS site_name, s.owner_id, se.source, se.utm_campaign
         FROM payments p
         JOIN sites s ON s.id = p.site_id
         LEFT JOIN sessions se ON se.site_id = p.site_id AND se.id = p.session_id
         WHERE p.id IN (${ids.map(() => '?').join(',')})`,
      )
      .bind(...ids)
      .all<PaymentRow>(),
    db
      .prepare('SELECT ps.*, u.email AS user_email FROM push_subscriptions ps LEFT JOIN users u ON u.id = ps.user_id')
      .all<SubscriptionRow & { user_email: string | null }>(),
  ]);
  if (!subs.results.length) return 0;

  const keys = await vapidKeys(db);
  const subject = vapidSubject(env, origin);
  const results = new Map<string, PushResult>();
  const sends: Promise<void>[] = [];
  for (const p of payments.results) {
    const event = paymentEvent(p);
    const message = paymentMessage(p);
    const topic = (await sha256Hex(p.id)).slice(0, 32);
    for (const sub of subs.results) {
      if (!canReceive(env, sub, p.owner_id) || !wants(sub, event, p.site_id)) continue;
      sends.push(sendPush(sub, message, keys, subject, { topic }).then((r) => merge(results, sub.id, r)));
    }
  }
  await Promise.all(sends);
  await recordResults(db, results);
  return sends.length;
}

/** After a payment webhook or the payments API answers, announce what it recorded without delaying the answer. */
export const flushPushAfter = async (c: Context<AppEnv>, next: Next) => {
  await next();
  if (c.res.status >= 300) return;
  const origin = new URL(c.req.url).origin;
  c.executionCtx.waitUntil(flushPush(c.env, origin).catch((e) => console.error('push flush failed', e)));
};

// ---------- the owner's devices

export const pushRoutes = new Hono<AppEnv>();
pushRoutes.use('*', requireUser);

pushRoutes.get('/key', async (c) => c.json({ publicKey: (await vapidKeys(c.env.DB)).publicKey }));

const publicSub = (s: SubscriptionRow) => ({
  id: s.id,
  endpoint: s.endpoint,
  label: s.label,
  events: s.events.split(',').filter(Boolean),
  mutedSites: parseMuted(s.muted_sites),
  createdAt: s.created_at,
  lastOkAt: s.last_ok_at,
});

async function ownSub(c: Context<AppEnv>) {
  return c.env.DB.prepare('SELECT * FROM push_subscriptions WHERE id = ? AND user_id = ?')
    .bind(c.req.param('id'), c.get('user').id)
    .first<SubscriptionRow>();
}

pushRoutes.get('/subscriptions', async (c) => {
  const rows = await c.env.DB.prepare('SELECT * FROM push_subscriptions WHERE user_id = ? ORDER BY created_at').bind(c.get('user').id).all<SubscriptionRow>();
  return c.json(rows.results.map(publicSub));
});

pushRoutes.post('/subscriptions', async (c) => {
  const body = await c.req.json().catch(() => null);
  const endpoint = typeof body?.endpoint === 'string' ? body.endpoint : '';
  const p256dh = typeof body?.keys?.p256dh === 'string' ? body.keys.p256dh : '';
  const auth = typeof body?.keys?.auth === 'string' ? body.keys.auth : '';
  if (!isPushEndpoint(endpoint)) return c.json({ error: 'unsupported push service' }, 400);
  try {
    if (!isP256Point(fromB64url(p256dh)) || fromB64url(auth).length !== 16) throw new Error();
  } catch {
    return c.json({ error: 'invalid subscription keys' }, 400);
  }
  const label = typeof body?.label === 'string' ? body.label.slice(0, 80) : null;
  const id = (await sha256Hex(endpoint)).slice(0, 32);
  // Re-subscribing a device (new keys, other account on the same browser) takes it over; preferences stay.
  await c.env.DB.prepare(
    `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, label, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
       label = COALESCE(excluded.label, push_subscriptions.label), failures = 0`,
  )
    .bind(id, c.get('user').id, endpoint, p256dh, auth, label, Date.now())
    .run();
  const row = await c.env.DB.prepare('SELECT * FROM push_subscriptions WHERE id = ?').bind(id).first<SubscriptionRow>();
  return c.json(publicSub(row!));
});

pushRoutes.patch('/subscriptions/:id', async (c) => {
  const sub = await ownSub(c);
  if (!sub) return c.json({ error: 'not found' }, 404);
  const body = await c.req.json().catch(() => ({}));
  let events = sub.events;
  if (Array.isArray(body.events)) {
    events = PUSH_EVENTS.filter((e) => body.events.includes(e)).join(',');
  }
  let muted = parseMuted(sub.muted_sites);
  if (typeof body.site === 'string' && typeof body.muted === 'boolean') {
    muted = muted.filter((s) => s !== body.site);
    if (body.muted) muted.push(body.site);
  }
  await c.env.DB.prepare('UPDATE push_subscriptions SET events = ?, muted_sites = ? WHERE id = ?')
    .bind(events, muted.length ? JSON.stringify(muted) : null, sub.id)
    .run();
  return c.json(publicSub({ ...sub, events, muted_sites: muted.length ? JSON.stringify(muted) : null }));
});

pushRoutes.delete('/subscriptions/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM push_subscriptions WHERE id = ? AND user_id = ?').bind(c.req.param('id'), c.get('user').id).run();
  return c.json({ ok: true });
});

pushRoutes.post('/subscriptions/:id/test', async (c) => {
  const sub = await ownSub(c);
  if (!sub) return c.json({ error: 'not found' }, 404);
  const message: PushMessage = { title: '🔔 Minilytics', body: 'Notifications work on this device.', url: '/', tag: 'test' };
  const result = await sendPush(sub, message, await vapidKeys(c.env.DB), vapidSubject(c.env, new URL(c.req.url).origin), { ttl: 300 });
  await recordResults(c.env.DB, new Map([[sub.id, result]]));
  if (result === 'ok') return c.json({ ok: true });
  return c.json({ error: result === 'gone' ? 'This device is no longer subscribed. Turn notifications on again.' : 'The push service refused the message. Try again.' }, 502);
});
