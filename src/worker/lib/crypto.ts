const enc = new TextEncoder();

export function randomId(bytes = 12): string {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(a, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, bytes * 2);
}

function b64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64(bytes: ArrayBuffer): string {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s);
}

async function hmac(key: Uint8Array<ArrayBuffer>, data: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', k, enc.encode(data));
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

/**
 * Verify a Standard Webhooks signature (used by Dodo Payments).
 * Signed content is `${id}.${timestamp}.${body}`, HMAC-SHA256 with the base64 secret after `whsec_`.
 */
export async function verifyStandardWebhook(
  secret: string,
  headers: { id: string | null; timestamp: string | null; signature: string | null },
  body: string,
  now = Date.now(),
  legacySecret = false,
): Promise<boolean> {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature) return false;
  const ts = Number(timestamp);
  if (!/^\d+$/.test(timestamp) || Math.abs(now / 1000 - ts) > 5 * 60) return false;
  let key: Uint8Array<ArrayBuffer>;
  try {
    key = legacySecret ? enc.encode(secret) : b64ToBytes(secret.startsWith('whsec_') ? secret.slice(6) : secret);
  } catch {
    return false;
  }
  if (!key.length) return false;
  const expected = bytesToB64(await hmac(key, `${id}.${timestamp}.${body}`));
  return signature
    .split(/\s+/)
    .some((sig) => sig.startsWith('v1,') && safeEqual(sig.slice(3), expected));
}

/**
 * Verify a Stripe webhook signature. The `Stripe-Signature` header is `t=<unix>,v1=<hex>[,v1=<hex>]`;
 * signed content is `${t}.${body}`, HMAC-SHA256 with the whole `whsec_...` secret as the key.
 */
export async function verifyStripeWebhook(secret: string, header: string | null, body: string, now = Date.now()): Promise<boolean> {
  if (!header) return false;
  const parts = header.split(',').map((p) => p.trim().split('='));
  const t = parts.find(([k]) => k === 't')?.[1] ?? '';
  if (!/^\d+$/.test(t) || Math.abs(now / 1000 - Number(t)) > 5 * 60) return false;
  const mac = new Uint8Array(await hmac(enc.encode(secret.trim()), `${t}.${body}`));
  const expected = Array.from(mac, (b) => b.toString(16).padStart(2, '0')).join('');
  return parts.some(([k, v]) => k === 'v1' && !!v && safeEqual(v, expected));
}

/** Sign a value for the dashboard login cookie. */
export async function signToken(secret: string, value: string): Promise<string> {
  const sig = bytesToB64(await hmac(enc.encode(secret), value)).replace(/=+$/, '');
  return `${value}.${sig}`;
}

export async function verifyToken(secret: string, token: string | undefined): Promise<string | null> {
  if (!token) return null;
  const i = token.lastIndexOf('.');
  if (i < 0) return null;
  const value = token.slice(0, i);
  const expected = await signToken(secret, value);
  return safeEqual(expected, token) ? value : null;
}

/** SHA-256 as lowercase hex (API tokens are stored only as this hash). */
export async function sha256Hex(value: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(value));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** SHA-256 as unpadded base64url, the PKCE S256 code challenge of a verifier. */
export async function pkceChallenge(verifier: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(verifier));
  return bytesToB64(d).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export { safeEqual };

/**
 * Dashboard password hash, stored as `hmac-sha256$<salt b64>$<mac b64>`, where the MAC is
 * HMAC-SHA256 keyed by SESSION_SECRET (a Worker Secret, never stored in D1) over
 * `<salt b64>:<password>`.
 *
 * Why not PBKDF2: Workers Free allows 10 ms of CPU per request, and PBKDF2-HMAC-SHA256 at
 * OWASP strength costs ~70 ms — the isolate is killed and the request 500s. A peppered
 * HMAC costs under a millisecond and is the right trade here: a leaked D1 dump alone
 * cannot be brute-forced (the key is not in it), online guessing is rate-limited
 * (10 wrong attempts / 15 min / IP, plus a 500 ms delay), and if SESSION_SECRET ever
 * leaks, rotate it — it also signs the login cookies, so the password adds nothing
 * in that scenario anyway.
 */
const PEPPERED_FORMAT = 'hmac-sha256';
const PEPPER_SALT_BYTES = 16;

export async function hashPassword(password: string, pepper: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(PEPPER_SALT_BYTES));
  const saltB64 = bytesToB64(salt.buffer);
  const mac = await hmac(enc.encode(pepper), `${saltB64}:${password}`);
  return `${PEPPERED_FORMAT}$${saltB64}$${bytesToB64(mac)}`;
}

export async function verifyPasswordHash(password: string, stored: string, pepper: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== PEPPERED_FORMAT) return false;
  let salt: Uint8Array<ArrayBuffer>;
  try {
    salt = b64ToBytes(parts[1]);
  } catch {
    return false;
  }
  const mac = await hmac(enc.encode(pepper), `${parts[1]}:${password}`);
  return constantTimeEqual(bytesToB64(mac), parts[2]);
}

/** Length-insensitive comparison: hash both sides first, so `safeEqual` never sees
 * different-length inputs — it returns early on a length mismatch, which would leak
 * the expected value's length through response timing. */
async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const [da, db] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  return safeEqual(bytesToB64(da), bytesToB64(db));
}

/**
 * Verify a Razorpay webhook: `X-Razorpay-Signature` is the hex HMAC-SHA256 of the raw body, keyed with the
 * webhook secret typed in Razorpay → Account & Settings → Webhooks.
 */
export async function verifyRazorpaySignature(secret: string, signature: string | null, body: string): Promise<boolean> {
  if (!secret || !signature) return false;
  const mac = new Uint8Array(await hmac(enc.encode(secret), body));
  const expected = Array.from(mac, (b) => b.toString(16).padStart(2, '0')).join('');
  return safeEqual(signature.trim().toLowerCase(), expected);
}

/** Constant-time regardless of input length (see `constantTimeEqual`). */
export async function passwordsMatch(a: string, b: string): Promise<boolean> {
  return constantTimeEqual(a, b);
}
