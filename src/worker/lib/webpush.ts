/**
 * Web Push with WebCrypto only (the `web-push` package needs Node's crypto):
 * - payload encryption, RFC 8291 (aes128gcm content coding, RFC 8188)
 * - VAPID authentication, RFC 8292 (an ES256 JWT signed with the instance's key)
 */

const enc = new TextEncoder();

export function b64url(bytes: ArrayBuffer | Uint8Array): string {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(value: string): Uint8Array<ArrayBuffer> {
  const b64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

async function hkdf(salt: Uint8Array<ArrayBuffer>, ikm: Uint8Array<ArrayBuffer>, info: Uint8Array<ArrayBuffer>, bytes: number) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
}

/** A P-256 public key in the uncompressed form browsers hand out (0x04 || x || y). */
export function isP256Point(bytes: Uint8Array) {
  return bytes.length === 65 && bytes[0] === 4;
}

/** The JWK of a P-256 key from its raw parts (used to import fixed keys, e.g. RFC test vectors). */
export function p256Jwk(publicKey: Uint8Array, privateKey?: Uint8Array): JsonWebKey {
  const jwk: JsonWebKey = { kty: 'EC', crv: 'P-256', x: b64url(publicKey.slice(1, 33)), y: b64url(publicKey.slice(33, 65)), ext: true };
  if (privateKey) jwk.d = b64url(privateKey);
  return jwk;
}

/**
 * Encrypt a push message for one subscription (RFC 8291, single record).
 * `fixed` pins the sender's ephemeral key and salt; only tests use it.
 */
export async function encryptPayload(
  plaintext: Uint8Array,
  uaPublic: Uint8Array<ArrayBuffer>,
  authSecret: Uint8Array<ArrayBuffer>,
  fixed?: { asPublic: Uint8Array<ArrayBuffer>; asPrivate: Uint8Array; salt: Uint8Array<ArrayBuffer> },
): Promise<Uint8Array<ArrayBuffer>> {
  let asKey: CryptoKey;
  let asPublic: Uint8Array<ArrayBuffer>;
  if (fixed) {
    asKey = await crypto.subtle.importKey('jwk', p256Jwk(fixed.asPublic, fixed.asPrivate), { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    asPublic = fixed.asPublic;
  } else {
    const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
    asKey = pair.privateKey;
    asPublic = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer);
  }
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));

  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey } as EcdhKeyDeriveParams, asKey, 256));

  const keyInfo = concat(enc.encode('WebPush: info\0'), uaPublic, asPublic);
  const ikm = await hkdf(authSecret, ecdhSecret, keyInfo, 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);

  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  // 0x02 marks the last (and only) record; no extra padding.
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, concat(plaintext, new Uint8Array([2]))));

  // Header: salt (16) || record size (uint32, 4096) || key id length (1) || key id (the sender's public key).
  const header = new Uint8Array(21);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = asPublic.length;
  return concat(header, asPublic, ciphertext);
}

export interface VapidKeys {
  /** base64url uncompressed public key, given to browsers as applicationServerKey and sent as `k=`. */
  publicKey: string;
  privateKey: CryptoKey;
}

export async function generateVapidKeys(): Promise<{ publicKey: string; privateJwk: string }> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  return {
    publicKey: b64url((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer),
    privateJwk: JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey)),
  };
}

export async function importVapidKeys(publicKey: string, privateJwk: string): Promise<VapidKeys> {
  const privateKey = await crypto.subtle.importKey('jwk', JSON.parse(privateJwk), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  return { publicKey, privateKey };
}

/** The `Authorization` header for a push service (RFC 8292). `subject` is a mailto: or https: contact. */
export async function vapidAuthorization(keys: VapidKeys, endpoint: string, subject: string, now = Date.now()): Promise<string> {
  const header = b64url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64url(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })));
  // WebCrypto's ECDSA signature is already the raw r || s that JWS (ES256) expects.
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, enc.encode(`${header}.${claims}`));
  return `vapid t=${header}.${claims}.${b64url(sig)}, k=${keys.publicKey}`;
}

/**
 * Push services a subscription may point at. The Worker POSTs to the endpoint a browser hands it,
 * so anything else (internal hosts, arbitrary sites) is refused.
 */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^web\.push\.apple\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];

export function isPushEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.port && PUSH_HOSTS.some((re) => re.test(url.hostname));
  } catch {
    return false;
  }
}

export type PushResult = 'ok' | 'gone' | 'retry';

export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** Encrypt and deliver one message. `gone` means the subscription is dead and should be deleted. */
export async function sendPush(target: PushTarget, payload: unknown, keys: VapidKeys, subject: string, opts: { ttl?: number; topic?: string } = {}): Promise<PushResult> {
  const body = await encryptPayload(enc.encode(JSON.stringify(payload)), fromB64url(target.p256dh), fromB64url(target.auth));
  const headers: Record<string, string> = {
    Authorization: await vapidAuthorization(keys, target.endpoint, subject),
    'Content-Encoding': 'aes128gcm',
    'Content-Type': 'application/octet-stream',
    TTL: String(opts.ttl ?? 86400),
    Urgency: 'high',
  };
  // A topic replaces a not-yet-delivered message with the same topic (max 32 base64url characters).
  if (opts.topic) headers.Topic = opts.topic.replace(/[^\w-]/g, '').slice(0, 32);
  try {
    const res = await fetch(target.endpoint, { method: 'POST', headers, body });
    if (res.ok) return 'ok';
    // The browser unsubscribed or the subscription expired. Other errors (including 400/403, which could be
    // our own bug) count as failures, and the caller drops a subscription after several in a row.
    if (res.status === 404 || res.status === 410) return 'gone';
    return 'retry';
  } catch {
    return 'retry';
  }
}
