import type { Context, Next } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { AppEnv, Env, Site } from './env';
import { hashPassword, passwordsMatch, randomId, signToken, verifyPasswordHash, verifyToken } from './lib/crypto';

/**
 * Two modes:
 *  - self-hosted (default): one owner, password login (ADMIN_PASSWORD), sees every site.
 *  - hosted: set GOOGLE_CLIENT_ID/SECRET; anyone can sign in with Google, pays for a plan and sees only their own sites.
 *    Emails in ADMIN_EMAILS never pay and also own the sites created before accounts existed.
 */
export const isHosted = (env: Env) => !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);

export interface User {
  id: string;
  email: string | null;
  name: string | null;
  avatar: string | null;
  admin: boolean;
  paid: boolean;
  plan_status: string;
  plan_until: number | null;
  /** 'lifetime' | 'monthly' once they've paid. */
  plan: string | null;
}

interface UserRow {
  id: string;
  email: string;
  name: string | null;
  avatar: string | null;
  plan_status: string;
  plan_until: number | null;
  plan: string | null;
}

const SELF_HOSTED_OWNER: User = {
  id: 'admin',
  email: null,
  name: null,
  avatar: null,
  admin: true,
  paid: true,
  plan_status: 'active',
  plan_until: null,
  plan: null,
};

export const AUTH_COOKIE = 'ml_auth';
const AUTH_DAYS = 30;

/** Login / password-change brute-force limits, shared by both endpoints. */
export const MAX_FAILURES = 10;
export const LOCKOUT_MS = 15 * 60_000;

/**
 * Record a failed auth attempt for an IP and return how many failures that IP has
 * in the last LOCKOUT_MS. The insert and the count happen in one atomic batch
 * BEFORE the password is checked: checking first and recording afterwards would
 * let a burst of parallel guesses all slip under the limit.
 */
export async function recordAuthAttempt(db: D1Database, ip: string): Promise<number> {
  const now = Date.now();
  const [, , attempts] = await db.batch([
    db.prepare('DELETE FROM login_failures WHERE ts < ?').bind(now - LOCKOUT_MS),
    db.prepare('INSERT INTO login_failures (ip, ts) VALUES (?, ?)').bind(ip, now),
    db.prepare('SELECT COUNT(*) AS n FROM login_failures WHERE ip = ? AND ts > ?').bind(ip, now - LOCKOUT_MS),
  ]);
  return ((attempts.results[0] as { n: number } | undefined)?.n ?? 0);
}

/** A successful auth clears the IP's failure record, like the login endpoint does. */
export async function clearAuthFailures(db: D1Database, ip: string): Promise<void> {
  await db.prepare('DELETE FROM login_failures WHERE ip = ?').bind(ip).run();
}

/** SESSION_SECRET signs the login cookies and peppers the stored password hash, so a
 * short one is brute-forceable: password endpoints refuse to run with one. */
export const MIN_SESSION_SECRET_LENGTH = 32;
export function isSessionSecretStrong(env: Env): boolean {
  return (env.SESSION_SECRET ?? '').length >= MIN_SESSION_SECRET_LENGTH;
}
const OAUTH_COOKIE = 'ml_oauth';
const NEXT_COOKIE = 'ml_next';

/** Where sign-in may send people back to: only our own OAuth consent page (never another site). */
export const safeNext = (next: string | null | undefined): next is string => !!next && next.startsWith('/oauth/authorize?');

export function isAdminEmail(env: Env, email: string | null | undefined) {
  if (!email) return false;
  return (env.ADMIN_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
    .includes(email.toLowerCase());
}

/** Paid and not expired. plan_until NULL with an active plan means a one-time (lifetime) payment. */
export function planActive(status: string | null | undefined, until: number | null | undefined, now = Date.now()) {
  if (until) return until > now;
  return status === 'active';
}

/** Should events for this site still be recorded? (Self-hosted: always. Hosted: only while the owner has access.) */
export function siteOwnerActive(env: Env, site: Site & { owner_email?: string | null; owner_plan_status?: string | null; owner_plan_until?: number | null }) {
  if (!isHosted(env) || !site.owner_id) return true;
  return isAdminEmail(env, site.owner_email) || planActive(site.owner_plan_status, site.owner_plan_until);
}

export async function setSession(c: Context<AppEnv>, subject: string, pwdVersion = 0) {
  const expires = Date.now() + AUTH_DAYS * 86_400_000;
  // The password version is baked into the cookie, so changing the dashboard password
  // (which bumps the version) invalidates every session issued before the change.
  setCookie(c, AUTH_COOKIE, await signToken(c.env.SESSION_SECRET, `${subject}.${pwdVersion}.${expires}`), {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === 'https:',
    sameSite: 'Lax',
    path: '/',
    maxAge: AUTH_DAYS * 86_400,
  });
}

export function clearSession(c: Context<AppEnv>) {
  deleteCookie(c, AUTH_COOKIE, { path: '/' });
}

/** Minimum length for a new dashboard password (enforced server-side). */
export const MIN_PASSWORD_LENGTH = 12;

/** Current dashboard-password version (0 until the password is first changed in the panel). */
export async function getPasswordVersion(db: D1Database): Promise<number> {
  const row = await db
    .prepare("SELECT value FROM auth_settings WHERE key = 'admin_password_version'")
    .first<{ value: string }>()
    .catch(() => null);
  return Number(row?.value ?? 0) || 0;
}

/** Whether a password set in the panel (D1 hash) exists. */
export async function hasStoredAdminPassword(db: D1Database): Promise<boolean> {
  const row = await db
    .prepare("SELECT value FROM auth_settings WHERE key = 'admin_password_hash'")
    .first<{ value: string }>()
    .catch(() => null);
  return !!row?.value;
}

/**
 * Check the dashboard password. A hash set in the panel takes precedence; while none
 * exists, the ADMIN_PASSWORD Worker Secret is the password. The Secret therefore stays
 * usable as the initial password — and the password saved in a local password file is
 * only that initial password: once the password is changed in the panel, the saved
 * one stops working.
 */
export async function verifyAdminPassword(env: Env, password: string): Promise<boolean> {
  const row = await env.DB.prepare("SELECT value FROM auth_settings WHERE key = 'admin_password_hash'")
    .first<{ value: string }>()
    .catch(() => null);
  if (row?.value) {
    if (!env.SESSION_SECRET) return false;
    return verifyPasswordHash(password, row.value, env.SESSION_SECRET);
  }
  if (!env.ADMIN_PASSWORD) return false;
  return passwordsMatch(password, env.ADMIN_PASSWORD);
}

/** Store a new panel-set password hash and bump the version, invalidating old sessions. */
export async function setAdminPassword(db: D1Database, password: string, pepper: string): Promise<number> {
  const hash = await hashPassword(password, pepper);
  // The version bump is computed inside the upsert, so two concurrent password
  // changes cannot read the same version and both write it back.
  await db.batch([
    db.prepare("INSERT INTO auth_settings (key, value) VALUES ('admin_password_hash', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(hash),
    db.prepare("INSERT INTO auth_settings (key, value) VALUES ('admin_password_version', '1') ON CONFLICT(key) DO UPDATE SET value = CAST(COALESCE((SELECT value FROM auth_settings WHERE key = 'admin_password_version'), '0') AS INTEGER) + 1").bind(),
  ]);
  return getPasswordVersion(db);
}

/** The signed, unexpired session cookie, if any. Checks the signature only: nothing is read from the database yet. */
async function readSession(c: Context<AppEnv>): Promise<{ subject: string; version: number } | null> {
  if (!c.env.SESSION_SECRET) return null;
  const value = await verifyToken(c.env.SESSION_SECRET, getCookie(c, AUTH_COOKIE));
  if (!value) return null;
  const parts = value.split('.');
  if (parts.length < 2) return null;
  if (Number(parts[parts.length - 1]) <= Date.now()) return null;
  return { subject: parts[0], version: parts.length >= 3 ? Number(parts[1]) : 0 };
}

async function sessionUser(env: Env, session: { subject: string; version: number }): Promise<User | null> {
  if (session.subject === 'admin' && !isHosted(env)) {
    // Sessions issued before a password change carry the old version (or none).
    if (session.version !== (await getPasswordVersion(env.DB))) return null;
  }
  return userFromSubject(env, session.subject);
}

export async function currentUser(c: Context<AppEnv>): Promise<User | null> {
  const session = await readSession(c);
  return session && sessionUser(c.env, session);
}

/** The subject a session or API token acts as: "admin" (self-hosted password) or "u:<userId>" (hosted Google). */
export const subjectOf = (env: Env, user: User) => (isHosted(env) ? `u:${user.id}` : 'admin');

export async function userFromSubject(env: Env, subject: string): Promise<User | null> {
  // Self-hosted password session: "admin"
  if (subject === 'admin') return isHosted(env) ? null : SELF_HOSTED_OWNER;
  // Hosted Google session: "u:<userId>"
  if (!subject.startsWith('u:') || !isHosted(env)) return null;
  const row = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(subject.slice(2)).first<UserRow>();
  if (!row) return null;
  const admin = isAdminEmail(env, row.email);
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    avatar: row.avatar,
    admin,
    paid: admin || planActive(row.plan_status, row.plan_until),
    plan_status: row.plan_status,
    plan_until: row.plan_until,
    plan: row.plan,
  };
}

export const requireUser = async (c: Context<AppEnv>, next: Next) => {
  const user = await currentUser(c);
  if (!user) return c.json({ error: 'unauthorized' }, 401);
  c.set('user', user);
  await next();
};

/**
 * Signed in, and allowed to see the site in the path. Both lookups go out together: one after the other they cost
 * an extra trip to the database on every dashboard request. The site is only used once the user is known.
 */
export const requireSite = async (c: Context<AppEnv>, next: Next) => {
  const session = await readSession(c);
  if (!session) return c.json({ error: 'unauthorized' }, 401);
  const [user, site] = await Promise.all([
    sessionUser(c.env, session),
    c.env.DB.prepare('SELECT * FROM sites WHERE id = ?').bind(c.req.param('id')).first<Site>(),
  ]);
  if (!user) return c.json({ error: 'unauthorized' }, 401);
  if (!site || !canSeeSite(c.env, user, site)) return c.json({ error: 'site not found' }, 404);
  c.set('user', user);
  c.set('site', site);
  await next();
};

/** How site lists are sorted: as arranged by the owner, then (not yet arranged) oldest first. */
export const SITE_ORDER = 's.position IS NULL, s.position, s.created_at';

/** SQL that limits `sites s` to the ones this user may see. canSeeSite() is the same rule for a site already read. */
export function siteAccessSql(env: Env, user: User): { sql: string; params: unknown[] } {
  if (!isHosted(env)) return { sql: '1 = 1', params: [] };
  if (user.admin) return { sql: '(s.owner_id = ? OR s.owner_id IS NULL)', params: [user.id] };
  return { sql: 's.owner_id = ?', params: [user.id] };
}

export function canSeeSite(env: Env, user: User, site: Site): boolean {
  if (!isHosted(env)) return true;
  return site.owner_id == null ? user.admin : site.owner_id === user.id;
}

// ---------- Google sign-in (OAuth 2.0 authorization code flow)

function redirectUri(c: Context<AppEnv>) {
  return `${new URL(c.req.url).origin}/api/auth/google/callback`;
}

export async function googleStart(c: Context<AppEnv>) {
  if (!isHosted(c.env)) return c.text('Google sign-in is not configured', 404);
  const state = randomId(16);
  const cookieOpts = {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === 'https:',
    sameSite: 'Lax' as const,
    path: '/api/auth/google',
    maxAge: 600,
  };
  setCookie(c, OAUTH_COOKIE, state, cookieOpts);
  // Signing in to approve an AI app: come back to its consent page afterwards.
  const next = c.req.query('next');
  if (safeNext(next)) setCookie(c, NEXT_COOKIE, next, cookieOpts);
  else deleteCookie(c, NEXT_COOKIE, { path: '/api/auth/google' });
  const q = new URLSearchParams({
    client_id: c.env.GOOGLE_CLIENT_ID!,
    redirect_uri: redirectUri(c),
    response_type: 'code',
    scope: 'openid email profile',
    state,
    prompt: 'select_account',
  });
  return c.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${q}`);
}

function decodeJwtPayload(jwt: string): Record<string, any> {
  const part = jwt.split('.')[1] ?? '';
  const b64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))));
}

export async function googleCallback(c: Context<AppEnv>) {
  if (!isHosted(c.env)) return c.text('Google sign-in is not configured', 404);
  const fail = (msg: string) => c.redirect(`/?login_error=${encodeURIComponent(msg)}`);
  const state = c.req.query('state');
  const expected = getCookie(c, OAUTH_COOKIE);
  const next = getCookie(c, NEXT_COOKIE);
  deleteCookie(c, OAUTH_COOKIE, { path: '/api/auth/google' });
  deleteCookie(c, NEXT_COOKIE, { path: '/api/auth/google' });
  if (!state || !expected || state !== expected) return fail('Sign-in expired, please try again.');
  const code = c.req.query('code');
  if (!code) return fail(c.req.query('error') ?? 'Sign-in was cancelled.');

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: c.env.GOOGLE_CLIENT_ID!,
      client_secret: c.env.GOOGLE_CLIENT_SECRET!,
      redirect_uri: redirectUri(c),
      grant_type: 'authorization_code',
    }),
  });
  if (!res.ok) return fail('Google sign-in failed.');
  const tokens = await res.json<{ id_token?: string }>();
  if (!tokens.id_token) return fail('Google sign-in failed.');
  // The token came straight from Google over TLS, so its claims can be trusted; still check who it's for.
  const claims = decodeJwtPayload(tokens.id_token);
  const issOk = claims.iss === 'https://accounts.google.com' || claims.iss === 'accounts.google.com';
  if (!issOk || claims.aud !== c.env.GOOGLE_CLIENT_ID || !claims.sub || !claims.email || claims.email_verified === false) {
    return fail('Google sign-in failed.');
  }
  const email = String(claims.email).toLowerCase();
  const now = Date.now();
  const existing = await c.env.DB.prepare('SELECT id FROM users WHERE google_sub = ? OR email = ?')
    .bind(claims.sub, email)
    .first<{ id: string }>();
  const id = existing?.id ?? randomId(10);
  const stmts = [
    existing
      ? c.env.DB.prepare('UPDATE users SET google_sub = ?, email = ?, name = ?, avatar = ? WHERE id = ?').bind(
          claims.sub,
          email,
          claims.name ?? null,
          claims.picture ?? null,
          id,
        )
      : c.env.DB.prepare('INSERT INTO users (id, google_sub, email, name, avatar, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(
          id,
          claims.sub,
          email,
          claims.name ?? null,
          claims.picture ?? null,
          now,
        ),
  ];
  // The owner takes over the sites that existed before accounts were turned on.
  if (isAdminEmail(c.env, email)) stmts.push(c.env.DB.prepare('UPDATE sites SET owner_id = ? WHERE owner_id IS NULL').bind(id));
  await c.env.DB.batch(stmts);
  await setSession(c, `u:${id}`);
  if (safeNext(next)) return c.redirect(next);
  // ?signup=1 lets the app record a "signup_completed" goal for brand-new accounts.
  return c.redirect(existing ? '/' : '/?signup=1');
}
