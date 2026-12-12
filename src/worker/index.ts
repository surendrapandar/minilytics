import { Hono, type Context, type Next } from 'hono';
import { cors } from 'hono/cors';
import { bodyLimit } from 'hono/body-limit';
import { handleEvent } from './collect';
import { forgetSite, type AppEnv, type Site } from './env';
import { clearAuthFailures, clearSession, currentUser, getPasswordVersion, googleCallback, googleStart, hasStoredAdminPassword, isHosted, isSessionSecretStrong, MAX_FAILURES, MIN_PASSWORD_LENGTH, recordAuthAttempt, requireUser, setAdminPassword, setSession, siteAccessSql, SITE_ORDER, verifyAdminPassword } from './auth';
import { billingWebhook, checkout, planInfo } from './billing';
import { passwordsMatch, randomId } from './lib/crypto';
import { handleDodoWebhook, handleGoalApi, handlePaymentApi, handleStripeWebhook, learnDodoProducts, rematchPayments } from './payments';
import { rememberOwnerDevice } from './owner';
import { mcpOther, mcpPost } from './mcp';
import { authorizePage, authorizeSubmit, authServerMetadata, protectedResourceMetadata, registerClient, revoke, token } from './oauth';
import { createPersonalToken, listTokens, revokeGrant } from './tokens';
import { convertForeignPayments, getRate } from './fx';
import { breakdown, customers, funnel, makeCtx, overview, realtime, sparklines, visitorProfile, visitors, type FunnelStep } from './stats';
import { handleClearDatafastImport, handleImportBatch } from './importer';
import { handlePolarImport, handlePolarWebhook } from './polar';
import { handleRazorpayWebhook } from './razorpay';
import { polarId } from '../shared/polar';
import { NOTE_ICONS } from '../shared/noteIcons';
import { parseDay } from './lib/time';

import { collectBot, botStats, MAX_BODY as BOT_MAX_BODY } from './bots';
import { flushPushAfter, pushRoutes } from './push';
import { cleanName, displayName, NAME_MAX, setDisplayName } from './profile';
import { newShareToken, shareRoutes } from './share';

const app = new Hono<AppEnv>();

// Basic hardening for everything the Worker answers (API and app pages). Static files get the same
// headers from public/_headers. The tracking script and endpoint stay embeddable on customers' sites.
app.use('*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (c.req.path.startsWith('/api/') || c.req.path === '/mcp' || c.req.path.startsWith('/oauth/')) {
    // Stats, settings and secrets must never sit in a shared or browser cache.
    if (c.req.path !== '/api/event' && !c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store');
  } else {
    // The dashboard can't be framed by another site (clickjacking).
    c.header('X-Frame-Options', 'DENY');
    // <object> only for DuckDuckGo's favicons: the dashboard tells its placeholder from a real icon with one (see Favicon).
    c.header('Content-Security-Policy', "frame-ancestors 'none'; object-src https://icons.duckduckgo.com; base-uri 'self'");
  }
});

// ---------- public: tracking, webhooks, server-side API

app.use('/api/event', cors({ origin: '*', allowMethods: ['POST', 'OPTIONS'], maxAge: 86400 }));
app.post('/api/event', handleEvent);
// New payments are announced to the owner's devices once the webhook has answered.
app.use('/api/webhooks/*', flushPushAfter);
app.use('/api/v1/payments', flushPushAfter);
app.post('/api/webhooks/dodo/:siteId', handleDodoWebhook);
app.post('/api/webhooks/stripe/:siteId', handleStripeWebhook);
app.post('/api/webhooks/polar/:siteId', handlePolarWebhook);
app.post('/api/webhooks/razorpay/:siteId', handleRazorpayWebhook);
app.post('/api/v1/payments', handlePaymentApi);
app.post('/api/v1/goals', handleGoalApi);
app.post('/api/v1/bots', bodyLimit({ maxSize: BOT_MAX_BODY, onError: c => c.json({ error: 'Payload too large' }, 413) }), collectBot);

// ---------- AI assistants: MCP server + the OAuth flow that hands out its tokens
// Bearer tokens only (no cookies), so any origin may call these: browser-based MCP clients need CORS.

const aiCors = cors({
  origin: '*',
  allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Authorization', 'Content-Type', 'Mcp-Protocol-Version', 'Mcp-Session-Id', 'Last-Event-ID'],
  exposeHeaders: ['WWW-Authenticate', 'Mcp-Session-Id', 'Mcp-Protocol-Version'],
  maxAge: 86400,
});
app.use('/mcp', aiCors);
app.use('/.well-known/*', aiCors);
for (const p of ['/oauth/token', '/oauth/register', '/oauth/revoke']) app.use(p, aiCors);

app.post('/mcp', mcpPost);
app.on(['GET', 'DELETE', 'PUT', 'PATCH'], '/mcp', mcpOther);
// Some clients append the resource path to the well-known URLs (RFC 9728 / RFC 8414 path forms).
app.get('/.well-known/oauth-protected-resource', protectedResourceMetadata);
app.get('/.well-known/oauth-protected-resource/mcp', protectedResourceMetadata);
app.get('/.well-known/oauth-authorization-server', authServerMetadata);
app.get('/.well-known/oauth-authorization-server/mcp', authServerMetadata);
app.get('/.well-known/openid-configuration', authServerMetadata);
app.post('/oauth/register', registerClient);
app.get('/oauth/authorize', authorizePage);
app.post('/oauth/authorize', authorizeSubmit);
app.post('/oauth/token', token);
app.post('/oauth/revoke', revoke);

// Personal tokens and connected apps, managed from the dashboard.
app.use('/api/tokens', requireUser);
app.use('/api/tokens/*', requireUser);
app.get('/api/tokens', listTokens);
app.post('/api/tokens', createPersonalToken);
app.delete('/api/tokens/:id', revokeGrant);

// ---------- login

app.post('/api/auth/login', async (c) => {
  if (isHosted(c.env)) return c.json({ error: 'Use "Continue with Google".' }, 400);
  // Either the ADMIN_PASSWORD Secret or a password set in the panel must exist; the
  // panel-set one (D1 hash) takes precedence once it does.
  if ((!c.env.ADMIN_PASSWORD && !(await hasStoredAdminPassword(c.env.DB))) || !c.env.SESSION_SECRET) {
    return c.json({ error: 'Set ADMIN_PASSWORD and SESSION_SECRET (see README).' }, 500);
  }
  // A short SESSION_SECRET only blocks changing the password (its hash is peppered with it), never signing in:
  // refusing logins would lock existing installs out of their own dashboard after an update.
  // Lock an IP out after too many wrong passwords, so a public dashboard can't be brute-forced.
  // The attempt is recorded and counted in one atomic batch BEFORE the password is checked.
  const ip = c.req.header('cf-connecting-ip') ?? 'unknown';
  if ((await recordAuthAttempt(c.env.DB, ip)) > MAX_FAILURES) {
    return c.json({ error: 'Too many wrong attempts. Try again in 15 minutes.' }, 429);
  }
  const { password } = await c.req.json<{ password?: string }>().catch(() => ({ password: undefined }));
  if (!password || !(await verifyAdminPassword(c.env, password))) {
    await new Promise((r) => setTimeout(r, 500));
    return c.json({ error: 'Wrong password' }, 401);
  }
  await clearAuthFailures(c.env.DB, ip);
  await setSession(c, 'admin', await getPasswordVersion(c.env.DB));
  return c.json({ ok: true });
});

/**
 * Change the dashboard password from inside the panel (self-hosted only).
 * The ADMIN_PASSWORD Worker Secret cannot be rewritten by the Worker, so the new
 * password is stored as a SESSION_SECRET-peppered HMAC-SHA256 hash in D1 (see
 * crypto.ts for why a slow KDF cannot run on Workers Free) and takes over from the Secret;
 * the password saved in a local password file is only the initial one and stops
 * working after this. Bumping the password version invalidates every existing
 * session, including the one making this call, so the caller must sign in again.
 */
app.post('/api/auth/change-password', async (c) => {
  if (isHosted(c.env)) return c.json({ error: 'Password change is only available in self-hosted mode.' }, 400);
  const user = await currentUser(c);
  if (!user || !user.admin) return c.json({ error: 'unauthorized' }, 401);
  if (!isSessionSecretStrong(c.env)) {
    return c.json({ error: 'SESSION_SECRET must be at least 32 characters long (see README).' }, 500);
  }
  const body = await c.req
    .json<{ currentPassword?: string; newPassword?: string; confirmPassword?: string }>()
    .catch(() => ({}) as { currentPassword?: string; newPassword?: string; confirmPassword?: string });
  const { currentPassword, newPassword, confirmPassword } = body;
  if (!currentPassword || !newPassword) return c.json({ error: 'Current and new passwords are required.' }, 400);
  if (newPassword.length < MIN_PASSWORD_LENGTH) return c.json({ error: `New password must be at least ${MIN_PASSWORD_LENGTH} characters.` }, 400);
  if (confirmPassword !== undefined && confirmPassword !== newPassword) return c.json({ error: 'New passwords do not match.' }, 400);
  // Same brute-force protection as login: record the attempt first, lock the IP out
  // past MAX_FAILURES, and slow wrong guesses down, so a stolen session cannot be
  // used to guess the current password at full speed.
  const ip = c.req.header('cf-connecting-ip') ?? 'unknown';
  if ((await recordAuthAttempt(c.env.DB, ip)) > MAX_FAILURES) {
    return c.json({ error: 'Too many wrong attempts. Try again in 15 minutes.' }, 429);
  }
  if (!(await verifyAdminPassword(c.env, currentPassword))) {
    await new Promise((r) => setTimeout(r, 500));
    return c.json({ error: 'Current password is incorrect.' }, 401);
  }
  if (await passwordsMatch(newPassword, currentPassword)) return c.json({ error: 'New password must be different from the current password.' }, 400);
  if (!c.env.SESSION_SECRET) return c.json({ error: 'Set SESSION_SECRET (see README).' }, 500);
  await setAdminPassword(c.env.DB, newPassword, c.env.SESSION_SECRET);
  await clearAuthFailures(c.env.DB, ip);
  clearSession(c);
  return c.json({ ok: true });
});

app.get('/api/auth/google', googleStart);
app.get('/api/auth/google/callback', googleCallback);

app.post('/api/auth/logout', (c) => {
  clearSession(c);
  return c.json({ ok: true });
});

app.get('/api/auth/me', async (c) => {
  const user = await currentUser(c);
  if (user) c.executionCtx.waitUntil(rememberOwnerDevice(c, user).catch(() => {}));
  // The name chosen on the account page, kept apart from the Google name; read here only, not on every request.
  const named = user && { ...user, displayName: await displayName(c.env.DB, user.id) };
  return c.json({ loggedIn: !!user, hosted: isHosted(c.env), user: named });
});

// The account page: the name the dashboard addresses the owner by. null or "" clears it.
app.put('/api/account/profile', requireUser, async (c) => {
  const body = await c.req.json<{ name?: unknown }>().catch(() => null);
  const name = cleanName(body?.name);
  if (name === undefined) return c.json({ error: `Give a name of at most ${NAME_MAX} characters` }, 400);
  await setDisplayName(c.env.DB, c.get('user').id, name);
  return c.json({ name });
});

// ---------- public dashboards (read-only, no login; see share.ts)

app.route('/api/share', shareRoutes);

// ---------- billing (hosted mode)

app.get('/api/public/plan', async (c) => c.json(await planInfo(c.env)));
app.post('/api/billing/webhook', billingWebhook);
app.get('/api/billing/checkout', requireUser, checkout);

// ---------- dashboard API (login required)

app.use('/api/sites', requireUser);
app.use('/api/sites/*', requireUser);

const loadSite = async (c: Context<AppEnv>, next: Next) => {
  const access = siteAccessSql(c.env, c.get('user'));
  const site = await c.env.DB.prepare(`SELECT s.* FROM sites s WHERE s.id = ? AND ${access.sql}`)
    .bind(c.req.param('id'), ...access.params)
    .first<Site>();
  if (!site) return c.json({ error: 'site not found' }, 404);
  c.set('site', site);
  await next();
};
app.use('/api/sites/:id', loadSite);
app.use('/api/sites/:id/*', loadSite);

function cleanDomain(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/[/?#].*$/, '');
}

function validTimezone(tz: string) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const mask = (secret: string | null | undefined) => (secret ? '••••••••' : null);
const publicSite = (s: Site) => ({
  ...s,
  dodo_webhook_secret: mask(s.dodo_webhook_secret),
  stripe_webhook_secret: mask(s.stripe_webhook_secret),
  polar_webhook_secret: mask(s.polar_webhook_secret),
  razorpay_webhook_secret: mask(s.razorpay_webhook_secret),
});

app.get('/api/sites', async (c) => {
  const now = Date.now();
  const access = siteAccessSql(c.env, c.get('user'));
  const [sites, stats] = await c.env.DB.batch([
    c.env.DB.prepare(`SELECT s.* FROM sites s WHERE ${access.sql} ORDER BY ${SITE_ORDER}`).bind(...access.params),
    c.env.DB.prepare(
      `SELECT site_id, COUNT(DISTINCT visitor_id) AS visitors,
              COUNT(DISTINCT CASE WHEN last_seen_at > ? THEN visitor_id END) AS online
       FROM sessions WHERE started_at > ? GROUP BY site_id`,
    ).bind(now - 5 * 60_000, now - 86_400_000),
  ]);
  const by = new Map((stats.results as any[]).map((r) => [r.site_id, r]));
  return c.json(
    (sites.results as unknown as Site[]).map((s) => ({
      ...publicSite(s),
      visitors24h: by.get(s.id)?.visitors ?? 0,
      online: by.get(s.id)?.online ?? 0,
    })),
  );
});

// The order of the websites, as arranged on the all-websites page: one small write per site, only when saved.
app.use('/api/sites-order', requireUser);
app.put('/api/sites-order', async (c) => {
  const b = await c.req.json<{ ids?: unknown }>().catch(() => ({}) as { ids?: unknown });
  const ids = Array.isArray(b.ids) ? b.ids.filter((x): x is string => typeof x === 'string').slice(0, 500) : [];
  if (!ids.length) return c.json({ error: 'Send the site ids in order' }, 400);
  const access = siteAccessSql(c.env, c.get('user'));
  await c.env.DB.batch(
    ids.map((id, i) => c.env.DB.prepare(`UPDATE sites AS s SET position = ? WHERE s.id = ? AND ${access.sql}`).bind(i, id, ...access.params)),
  );
  return c.json({ ok: true });
});

// Every site's totals and sparkline for the all-websites view.
app.use('/api/sites-overview', requireUser);
app.get('/api/sites-overview', async (c) => {
  const access = siteAccessSql(c.env, c.get('user'));
  const rows = await c.env.DB.prepare(`SELECT s.id FROM sites s WHERE ${access.sql}`).bind(...access.params).all<{ id: string }>();
  // prev=0: the page's automatic refresh, which keeps the previous-period change it already shows.
  return c.json(await sparklines(c.env.DB, rows.results.map((r) => r.id), c.req.query('period') ?? '30d', Date.now(), c.req.query('prev') !== '0'));
});

// Today's rate between two currencies, so the all-websites view can add revenue from sites in different currencies.
app.use('/api/fx', requireUser);
app.get('/api/fx', async (c) => {
  const from = (c.req.query('from') ?? '').toUpperCase();
  const to = (c.req.query('to') ?? '').toUpperCase();
  if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to)) return c.json({ error: 'Give from and to as currency codes' }, 400);
  return c.json({ rate: await getRate(c.env.DB, from, to, Date.now()) });
});

app.post('/api/sites', async (c) => {
  const user = c.get('user');
  if (isHosted(c.env) && !user.paid) return c.json({ error: 'Choose a plan to add websites.' }, 402);
  const b = await c.req.json<Partial<Site>>().catch(() => ({}) as Partial<Site>);
  const domain = cleanDomain(b.domain ?? '');
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) return c.json({ error: 'Enter a domain like example.com' }, 400);
  if (b.timezone && !validTimezone(b.timezone)) return c.json({ error: 'Unknown timezone' }, 400);
  const tz = b.timezone || 'UTC';
  const site: Site = {
    id: randomId(8),
    name: (b.name || domain).slice(0, 100),
    domain,
    timezone: tz,
    currency: (b.currency || 'USD').toUpperCase().slice(0, 3),
    api_key: 'ml_' + randomId(16),
    dodo_webhook_secret: null,
    created_at: Date.now(),
  };
  await c.env.DB.prepare(
    'INSERT INTO sites (id, name, domain, timezone, currency, api_key, dodo_webhook_secret, created_at, owner_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(site.id, site.name, site.domain, site.timezone, site.currency, site.api_key, null, site.created_at, isHosted(c.env) ? user.id : null)
    .run();
  return c.json(publicSite(site));
});

app.get('/api/sites/:id', (c) => c.json(publicSite(c.get('site'))));

app.patch('/api/sites/:id', async (c) => {
  const site = c.get('site');
  const b = await c.req.json<Partial<Site>>().catch(() => ({}) as Partial<Site>);
  const next = { ...site };
  if (typeof b.name === 'string' && b.name.trim()) next.name = b.name.trim().slice(0, 100);
  if (typeof b.domain === 'string') {
    const d = cleanDomain(b.domain);
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)) return c.json({ error: 'Enter a domain like example.com' }, 400);
    next.domain = d;
  }
  if (typeof b.timezone === 'string') {
    if (!validTimezone(b.timezone)) return c.json({ error: 'Unknown timezone' }, 400);
    next.timezone = b.timezone;
  }
  if (typeof b.currency === 'string' && /^[A-Za-z]{3}$/.test(b.currency)) next.currency = b.currency.toUpperCase();
  if (typeof b.dodo_webhook_secret === 'string' && !b.dodo_webhook_secret.includes('•')) {
    next.dodo_webhook_secret = b.dodo_webhook_secret.trim() || null;
  }
  if (typeof b.stripe_webhook_secret === 'string' && !b.stripe_webhook_secret.includes('•')) {
    next.stripe_webhook_secret = b.stripe_webhook_secret.trim() || null;
  }
  if (typeof b.polar_webhook_secret === 'string' && !b.polar_webhook_secret.includes('•')) {
    const secret = b.polar_webhook_secret.trim();
    if (secret.length > 256 || /\s/.test(secret)) return c.json({ error: 'Enter a valid Polar webhook signing secret' }, 400);
    next.polar_webhook_secret = secret || null;
  }
  if (typeof b.polar_product_ids === 'string') {
    const ids = b.polar_product_ids.split(/[\s,]+/).filter(Boolean).map(polarId);
    if (ids.some((id) => !id)) return c.json({ error: 'Enter Polar product IDs as UUIDs, separated by commas or spaces' }, 400);
    next.polar_product_ids = [...new Set(ids)].join(',') || null;
  }
  if (typeof b.razorpay_webhook_secret === 'string' && !b.razorpay_webhook_secret.includes('•')) {
    const secret = b.razorpay_webhook_secret.trim();
    if (secret.length > 256 || /\s/.test(secret)) return c.json({ error: 'Enter a valid Razorpay webhook secret' }, 400);
    next.razorpay_webhook_secret = secret || null;
  }
  if (typeof b.razorpay_filter_ids === 'string') {
    const ids = b.razorpay_filter_ids.split(/[\s,]+/).filter(Boolean);
    if (ids.some((id) => !/^(plink|plan)_\w{4,64}$/.test(id))) {
      return c.json({ error: 'Enter Razorpay payment link (plink_…) or plan (plan_…) IDs, separated by commas or spaces' }, 400);
    }
    next.razorpay_filter_ids = [...new Set(ids)].join(',') || null;
  }
  if (typeof b.dodo_product_ids === 'string') {
    const ids = b.dodo_product_ids.split(/[\s,]+/).filter((x) => /^pdt_[\w-]+$/.test(x));
    next.dodo_product_ids = ids.join(',') || null;
  }
  await c.env.DB.prepare(
    `UPDATE sites SET name = ?, domain = ?, timezone = ?, currency = ?, dodo_webhook_secret = ?,
     dodo_product_ids = ?, stripe_webhook_secret = ?, polar_webhook_secret = ?, polar_product_ids = ?,
     razorpay_webhook_secret = ?, razorpay_filter_ids = ? WHERE id = ?`,
  )
    .bind(
      next.name,
      next.domain,
      next.timezone,
      next.currency,
      next.dodo_webhook_secret,
      next.dodo_product_ids ?? null,
      next.stripe_webhook_secret ?? null,
      next.polar_webhook_secret ?? null,
      next.polar_product_ids ?? null,
      next.razorpay_webhook_secret ?? null,
      next.razorpay_filter_ids ?? null,
      site.id,
    )
    .run();
  forgetSite(site.id);
  // Revenue is stored in the site's currency, so a new currency converts what's already there.
  if (next.currency !== site.currency) c.executionCtx.waitUntil(convertForeignPayments(c.env.DB, next).catch(() => 0));
  return c.json(publicSite(next));
});

app.post('/api/sites/:id/rotate-key', async (c) => {
  const key = 'ml_' + randomId(16);
  await c.env.DB.prepare('UPDATE sites SET api_key = ? WHERE id = ?').bind(key, c.get('site').id).run();
  return c.json({ api_key: key });
});

// Turn the public dashboard link on or off. Off forgets the token, so a link shared earlier stops working for good.
app.post('/api/sites/:id/share', async (c) => {
  const b = await c.req.json<{ enabled?: boolean }>().catch(() => ({}) as { enabled?: boolean });
  const site = c.get('site');
  const token = b.enabled ? (site.share_token ?? newShareToken()) : null;
  await c.env.DB.prepare('UPDATE sites SET share_token = ? WHERE id = ?').bind(token, site.id).run();
  return c.json({ share_token: token });
});

app.delete('/api/sites/:id', async (c) => {
  const id = c.get('site').id;
  await c.env.DB.batch(
    // Everything stored for the site, including crawler requests and payment routing records.
    ['events', 'sessions', 'visitors', 'payments', 'funnels', 'payment_claims', 'pending_payments', 'dodo_products', 'bot_hits', 'chart_notes', 'push_outbox'].map((t) =>
      c.env.DB.prepare(`DELETE FROM ${t} WHERE site_id = ?`).bind(id),
    ).concat(c.env.DB.prepare('DELETE FROM sites WHERE id = ?').bind(id)),
  );
  forgetSite(id);
  return c.json({ ok: true });
});

app.get('/api/sites/:id/bots', botStats);

// ---------- push notifications (the signed-in owner's devices)

app.route('/api/push', pushRoutes);

// Import historical data (DataFast / Plausible)
app.post('/api/sites/:id/import/datafast', handleImportBatch);
app.post('/api/sites/:id/import/polar', handlePolarImport);
app.delete('/api/sites/:id/import/datafast', handleClearDatafastImport);

// ---------- stats

app.get('/api/sites/:id/overview', async (c) => {
  // Payments recorded before conversion existed, or while exchange rates were unreachable.
  await convertForeignPayments(c.env.DB, c.get('site')).catch(() => 0);
  return c.json(await overview(makeCtx(c), { compare: c.req.query('compare') === '1' }));
});

app.get('/api/sites/:id/breakdown', async (c) => {
  try {
    return c.json(await breakdown(makeCtx(c), c.req.query('dim') ?? 'source', Number(c.req.query('limit')) || 100));
  } catch (e) {
    return c.json({ error: (e as Error).message }, 400);
  }
});

// Dodo payments that couldn't be placed on a site yet, grouped by product.
app.get('/api/sites/:id/pending-payments', async (c) => {
  const r = await c.env.DB.prepare(
    `SELECT product_id, COUNT(*) AS count, SUM(json_extract(payload, '$.amount')) AS amount, MAX(json_extract(payload, '$.currency')) AS currency
     FROM pending_payments WHERE site_id = ? GROUP BY product_id ORDER BY MAX(ts) DESC`,
  )
    .bind(c.get('site').id)
    .all();
  return c.json(r.results);
});
app.post('/api/sites/:id/pending-payments', async (c) => {
  const b = await c.req.json<{ product_id?: string }>().catch(() => ({}) as { product_id?: string });
  if (!b.product_id || !/^pdt_[\w-]+$/.test(b.product_id)) return c.json({ error: 'product_id is required' }, 400);
  await learnDodoProducts(c.env.DB, c.get('site'), [b.product_id]);
  return c.json({ ok: true });
});
app.post('/api/sites/:id/rematch', async (c) => c.json(await rematchPayments(c.env.DB, c.get('site'))));
app.get('/api/sites/:id/realtime', async (c) => c.json(await realtime(c.env.DB, c.get('site'))));
app.get('/api/sites/:id/customers', async (c) => c.json(await customers(makeCtx(c))));
app.get('/api/sites/:id/visitors', async (c) => c.json(await visitors(makeCtx(c))));
app.get('/api/sites/:id/visitors/:vid', async (c) =>
  c.json(await visitorProfile(c.env.DB, c.get('site'), c.req.param('vid'))),
);

// Notes pinned to the overview chart. They come back with the overview, so only writes live here.
app.post('/api/sites/:id/notes', async (c) => {
  const b = await c.req
    .json<{ date?: string; time?: string; text?: string; icon?: string | null; url?: string | null }>()
    .catch(() => ({}) as { date?: string; time?: string; text?: string; icon?: string | null; url?: string | null });
  const site = c.get('site');
  const text = typeof b.text === 'string' ? b.text.trim().slice(0, 280) : '';
  const day = typeof b.date === 'string' ? parseDay(b.date, site.timezone) : null;
  if (!text || day === null) return c.json({ error: 'A note needs a date and some text' }, 400);
  const t = typeof b.time === 'string' ? /^([01]\d|2[0-3]):([0-5]\d)$/.exec(b.time) : null;
  const ts = day + (t ? (+t[1] * 60 + +t[2]) * 60_000 : 0);
  const icon = typeof b.icon === 'string' && Object.hasOwn(NOTE_ICONS, b.icon) ? b.icon : null;
  let url: string | null = null;
  if (typeof b.url === 'string' && b.url.trim()) {
    try {
      const u = new URL(b.url.trim());
      if (u.protocol === 'https:' || u.protocol === 'http:') url = u.toString().slice(0, 500);
    } catch {}
    if (!url) return c.json({ error: 'The link must be a full http(s) URL' }, 400);
  }
  const count = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM chart_notes WHERE site_id = ?').bind(site.id).first<{ n: number }>();
  if ((count?.n ?? 0) >= 2000) return c.json({ error: 'This site already has 2000 notes. Delete some first.' }, 400);
  const id = randomId(8);
  await c.env.DB.prepare('INSERT INTO chart_notes (id, site_id, ts, text, icon, url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, site.id, ts, text, icon, url, Date.now())
    .run();
  return c.json({ id, ts, text, icon, url });
});

app.delete('/api/sites/:id/notes/:nid', async (c) => {
  await c.env.DB.prepare('DELETE FROM chart_notes WHERE id = ? AND site_id = ?').bind(c.req.param('nid'), c.get('site').id).run();
  return c.json({ ok: true });
});

app.get('/api/sites/:id/funnels', async (c) => {
  const res = await c.env.DB.prepare('SELECT * FROM funnels WHERE site_id = ? ORDER BY created_at').bind(c.get('site').id).all();
  return c.json(res.results.map((f: any) => ({ ...f, steps: JSON.parse(f.steps) })));
});

app.post('/api/sites/:id/funnels', async (c) => {
  const b = await c.req.json<{ name?: string; steps?: FunnelStep[] }>().catch(() => ({}) as { name?: string; steps?: FunnelStep[] });
  const steps = (b.steps ?? [])
    .filter((s) => (s.type === 'page' || s.type === 'goal') && typeof s.value === 'string' && s.value.trim())
    .slice(0, 10)
    .map((s) => ({ type: s.type, value: s.value.trim().slice(0, 200) }));
  if (!b.name?.trim() || steps.length < 2) return c.json({ error: 'A funnel needs a name and at least 2 steps' }, 400);
  const id = randomId(8);
  await c.env.DB.prepare('INSERT INTO funnels (id, site_id, name, steps, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(id, c.get('site').id, b.name.trim().slice(0, 100), JSON.stringify(steps), Date.now())
    .run();
  return c.json({ id, name: b.name.trim(), steps });
});

app.delete('/api/sites/:id/funnels/:fid', async (c) => {
  await c.env.DB.prepare('DELETE FROM funnels WHERE id = ? AND site_id = ?').bind(c.req.param('fid'), c.get('site').id).run();
  return c.json({ ok: true });
});

app.get('/api/sites/:id/funnels/:fid/stats', async (c) => {
  const f = await c.env.DB.prepare('SELECT * FROM funnels WHERE id = ? AND site_id = ?')
    .bind(c.req.param('fid'), c.get('site').id)
    .first<{ steps: string }>();
  if (!f) return c.json({ error: 'funnel not found' }, 404);
  return c.json(await funnel(makeCtx(c), JSON.parse(f.steps)));
});

app.all('/api/*', (c) => c.json({ error: 'not found' }, 404));

// Static files are served before the Worker runs. What reaches here is a client-side route, or a page that doesn't exist.
const PUBLIC_PAGES = /^\/(terms|privacy|refund)\/?$/;
const APP_PAGES = /^\/(account\/?|billing(\/.*)?|site\/[\w-]+(\/settings)?\/?|share\/[a-z0-9]+\/?)$/;

app.all('*', async (c) => {
  const path = new URL(c.req.url).pathname;
  const index = await c.env.ASSETS.fetch(new URL('/', c.req.url));
  const headers = new Headers(index.headers);
  // Signed-in pages are private and unknown paths shouldn't rank: keep both out of search results.
  if (!PUBLIC_PAGES.test(path)) headers.set('X-Robots-Tag', 'noindex');
  const status = PUBLIC_PAGES.test(path) || APP_PAGES.test(path) ? 200 : 404;
  return new Response(index.body, { status, headers });
});

// Unexpected failures answer in JSON so the dashboard can say what went wrong. The common one on the
// free plan is D1's daily row-read limit: every query fails until it resets at midnight UTC.
app.onError((err, c) => {
  console.error(err);
  if (/daily row (read|write) limit/i.test(err.message)) {
    return c.json({ error: "The database hit Cloudflare's free daily limit. It resets at 00:00 UTC, or upgrade to Workers Paid." }, 503);
  }
  return c.json({ error: 'Something went wrong. Try again in a moment.' }, 500);
});

export default app;
