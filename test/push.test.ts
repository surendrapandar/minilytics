import { createDecipheriv, createECDH, hkdfSync, webcrypto } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/worker/env';
import { b64url, encryptPayload, fromB64url, generateVapidKeys, importVapidKeys, isPushEndpoint, vapidAuthorization } from '../src/worker/lib/webpush';
import { canReceive, flushPush, formatMoney, paymentMessage, wants, type PaymentRow } from '../src/worker/push';

// ---------- a D1 stand-in over node:sqlite with the real migrations (needs Node 22.5+)

function schemaDb() {
  const db = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(f, dir), 'utf8'));
  return db;
}

function d1(db: DatabaseSync): D1Database {
  const stmt = (sql: string, params: any[] = []): any => ({
    bind: (...p: any[]) => stmt(sql, p),
    all: async () => ({ results: db.prepare(sql).all(...params) }),
    first: async () => db.prepare(sql).get(...params) ?? null,
    run: async () => {
      const r = db.prepare(sql).run(...params);
      return { meta: { changes: Number(r.changes) } };
    },
  });
  return {
    prepare: (sql: string) => stmt(sql),
    batch: async (stmts: any[]) => {
      const out = [];
      for (const s of stmts) out.push(await s.all());
      return out;
    },
  } as unknown as D1Database;
}

const now = () => Date.now();
const UA_PUBLIC = 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4';
const UA_PRIVATE = 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94';
const AUTH = 'BTBZMqHH6r4Tts7J_aSIgg';

function seed(db: DatabaseSync, opts: { subs?: number; owner?: string | null } = {}) {
  db.prepare(`INSERT INTO sites (id, name, domain, timezone, currency, api_key, created_at, owner_id) VALUES ('s1', 'ShipKit', 'shipkit.dev', 'UTC', 'EUR', 'k', 0, ?)`).run(
    opts.owner ?? null,
  );
  for (let i = 0; i < (opts.subs ?? 1); i++) {
    db.prepare(`INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at) VALUES (?, 'admin', ?, ?, ?, 0)`).run(
      `sub${i}`,
      `https://fcm.googleapis.com/fcm/send/device${i}`,
      UA_PUBLIC,
      AUTH,
    );
  }
}

function pay(db: DatabaseSync, id: string, extra: { ts?: number; amount?: number; kind?: string; provider?: string } = {}) {
  db.prepare(
    `INSERT INTO payments (id, site_id, provider, ts, amount, kind, currency, name) VALUES (?, 's1', ?, ?, ?, ?, 'EUR', 'Ada')
     ON CONFLICT (id) DO UPDATE SET amount = excluded.amount`,
  ).run(id, extra.provider ?? 'stripe', extra.ts ?? now(), extra.amount ?? 2900, extra.kind ?? 'payment');
}

const outbox = (db: DatabaseSync) => db.prepare('SELECT payment_id FROM push_outbox ORDER BY payment_id').all().map((r: any) => r.payment_id);

describe('payments_push trigger', () => {
  it('queues a new payment once, however many times it is upserted', () => {
    const db = schemaDb();
    seed(db);
    pay(db, 'p1');
    pay(db, 'p1', { amount: 3100 }); // provider retry / second Stripe event
    expect(outbox(db)).toEqual(['p1']);
  });

  it('skips old payments, imports, zero amounts and instances without devices', () => {
    const db = schemaDb();
    seed(db);
    pay(db, 'old', { ts: now() - 2 * 3600_000 });
    pay(db, 'imported', { provider: 'datafast' });
    pay(db, 'free', { amount: 0 });
    expect(outbox(db)).toEqual([]);

    const empty = schemaDb();
    seed(empty, { subs: 0 });
    pay(empty, 'p1');
    expect(outbox(empty)).toEqual([]);
  });

  it('queues refunds (negative amounts) too', () => {
    const db = schemaDb();
    seed(db);
    pay(db, 'r1', { amount: -2900, kind: 'refund' });
    expect(outbox(db)).toEqual(['r1']);
  });

  it('is emptied when the site is deleted', () => {
    const db = schemaDb();
    seed(db);
    pay(db, 'p1');
    db.prepare('DELETE FROM payments WHERE site_id = ?').run('s1');
    db.prepare('DELETE FROM sites WHERE id = ?').run('s1');
    expect(outbox(db)).toEqual([]);
  });
});

// ---------- encryption (RFC 8291), checked against the RFC's example and decrypted with Node's own crypto

describe('encryptPayload', () => {
  const plaintext = new TextEncoder().encode('When I grow up, I want to be a watermelon');

  it('matches the RFC 8291 appendix A example', async () => {
    const body = await encryptPayload(plaintext, fromB64url(UA_PUBLIC), fromB64url(AUTH), {
      asPublic: fromB64url('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8'),
      asPrivate: fromB64url('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'),
      salt: fromB64url('DGv6ra1nlYgDCS1FRnbzlw'),
    });
    expect(b64url(body)).toBe(
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
    );
  });

  it('decrypts with an independent implementation (random key and salt)', async () => {
    const body = Buffer.from(await encryptPayload(plaintext, fromB64url(UA_PUBLIC), fromB64url(AUTH)));
    const salt = body.subarray(0, 16);
    const keyLen = body[20];
    const asPublic = body.subarray(21, 21 + keyLen);
    const ciphertext = body.subarray(21 + keyLen);

    const ecdh = createECDH('prime256v1');
    ecdh.setPrivateKey(Buffer.from(fromB64url(UA_PRIVATE)));
    const secret = ecdh.computeSecret(asPublic);
    const info = Buffer.concat([Buffer.from('WebPush: info\0'), Buffer.from(fromB64url(UA_PUBLIC)), asPublic]);
    const ikm = Buffer.from(hkdfSync('sha256', secret, Buffer.from(fromB64url(AUTH)), info, 32));
    const cek = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16));
    const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12));
    const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
    decipher.setAuthTag(ciphertext.subarray(-16));
    const padded = Buffer.concat([decipher.update(ciphertext.subarray(0, -16)), decipher.final()]);

    expect(body.readUInt32BE(16)).toBe(4096);
    expect(padded.at(-1)).toBe(2);
    expect(padded.subarray(0, -1).toString()).toBe('When I grow up, I want to be a watermelon');
  });
});

describe('VAPID', () => {
  it('signs a JWT for the push service origin that verifies with the public key', async () => {
    const generated = await generateVapidKeys();
    const keys = await importVapidKeys(generated.publicKey, generated.privateJwk);
    const header = await vapidAuthorization(keys, 'https://web.push.apple.com/abc', 'mailto:me@example.com', 1_700_000_000_000);
    const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(header)!;
    expect(k).toBe(generated.publicKey);
    const [h, c, s] = jwt.split('.');
    expect(JSON.parse(new TextDecoder().decode(fromB64url(c)))).toEqual({ aud: 'https://web.push.apple.com', exp: 1_700_000_000 + 12 * 3600, sub: 'mailto:me@example.com' });
    const pub = await webcrypto.subtle.importKey('raw', fromB64url(k), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const ok = await webcrypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, fromB64url(s), new TextEncoder().encode(`${h}.${c}`));
    expect(ok).toBe(true);
  });
});

describe('isPushEndpoint', () => {
  it('only accepts https endpoints of known push services', () => {
    for (const ok of [
      'https://fcm.googleapis.com/fcm/send/abc',
      'https://web.push.apple.com/QH1',
      'https://updates.push.services.mozilla.com/wpush/v2/x',
      'https://wns2-par02p.notify.windows.com/w/?token=x',
    ])
      expect(isPushEndpoint(ok)).toBe(true);
    for (const bad of [
      'http://fcm.googleapis.com/fcm/send/abc',
      'https://fcm.googleapis.com:8443/x',
      'https://evil.com/fcm.googleapis.com',
      'https://fcm.googleapis.com.evil.com/x',
      'https://169.254.169.254/latest',
      'https://localhost/x',
      'not a url',
    ])
      expect(isPushEndpoint(bad)).toBe(false);
  });
});

// ---------- who gets what

const selfHosted = {} as Env;
const hosted = { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret', ADMIN_EMAILS: 'boss@example.com' } as Env;

describe('recipients', () => {
  it('self-hosted: the admin hears about every site', () => {
    expect(canReceive(selfHosted, { user_id: 'admin' }, null)).toBe(true);
    expect(canReceive(selfHosted, { user_id: 'u1' }, null)).toBe(false);
  });

  it('hosted: owners only hear about their own sites, admins about sites with no owner', () => {
    expect(canReceive(hosted, { user_id: 'u1' }, 'u1')).toBe(true);
    expect(canReceive(hosted, { user_id: 'u2' }, 'u1')).toBe(false);
    expect(canReceive(hosted, { user_id: 'admin' }, 'u1')).toBe(false);
    expect(canReceive(hosted, { user_id: 'u9', user_email: 'boss@example.com' }, null)).toBe(true);
    expect(canReceive(hosted, { user_id: 'u2', user_email: 'someone@example.com' }, null)).toBe(false);
  });

  it('respects chosen events and muted sites', () => {
    expect(wants({ events: 'payment,renewal', muted_sites: null }, 'payment', 's1')).toBe(true);
    expect(wants({ events: 'payment,renewal', muted_sites: null }, 'refund', 's1')).toBe(false);
    expect(wants({ events: 'payment', muted_sites: '["s1"]' }, 'payment', 's1')).toBe(false);
    expect(wants({ events: 'payment', muted_sites: '["s2"]' }, 'payment', 's1')).toBe(true);
  });
});

describe('paymentMessage', () => {
  const base: PaymentRow = {
    id: 'p1', site_id: 's1', amount: 2900, currency: 'EUR', kind: 'payment', renewal: 0, name: 'Ada', email: null,
    site_name: 'ShipKit', owner_id: null, source: 'X', utm_campaign: 'launch',
  };

  it('says how much, who and where from', () => {
    expect(paymentMessage(base)).toEqual({ title: '💰 +€29.00 · ShipKit', body: 'Ada · via X (launch)', url: '/site/s1', tag: 'payment-p1' });
    expect(paymentMessage({ ...base, renewal: 1 }).title).toBe('🔁 Renewal +€29.00 · ShipKit');
    expect(paymentMessage({ ...base, amount: -2900, kind: 'refund' }).title).toBe('↩️ Refund -€29.00 · ShipKit');
    expect(paymentMessage({ ...base, name: null, source: null, utm_campaign: null }).body).toBe('Someone · source unknown');
    expect(paymentMessage({ ...base, source: 'Direct/None', utm_campaign: null }).body).toBe('Ada · direct visit');
  });

  it('formats zero-decimal currencies', () => {
    expect(formatMoney(5000, 'JPY')).toBe('+¥5,000');
  });
});

// ---------- end to end: outbox → push services

describe('flushPush', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends each queued payment to every device once, and forgets dead devices', async () => {
    const db = schemaDb();
    seed(db, { subs: 2 });
    pay(db, 'p1');
    const calls: { url: string; headers: Record<string, string> }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push({ url, headers: init.headers as Record<string, string> });
      return new Response(null, { status: url.endsWith('device1') ? 410 : 201 });
    });
    const env = { DB: d1(db) } as Env;

    expect(await flushPush(env, 'https://stats.example.com')).toBe(2);
    expect(calls.map((c) => c.url).sort()).toEqual(['https://fcm.googleapis.com/fcm/send/device0', 'https://fcm.googleapis.com/fcm/send/device1']);
    expect(calls[0].headers['Content-Encoding']).toBe('aes128gcm');
    expect(calls[0].headers.Authorization).toMatch(/^vapid t=.+, k=.+$/);
    expect(outbox(db)).toEqual([]);
    expect(db.prepare('SELECT id, failures, last_ok_at IS NOT NULL AS ok FROM push_subscriptions').all()).toEqual([{ id: 'sub0', failures: 0, ok: 1 }]);

    // Nothing left to send.
    expect(await flushPush(env, 'https://stats.example.com')).toBe(0);
  });

  it('drops a device after repeated failures', async () => {
    const db = schemaDb();
    seed(db);
    vi.stubGlobal('fetch', async () => new Response(null, { status: 500 }));
    const env = { DB: d1(db) } as Env;
    for (let i = 0; i < 5; i++) {
      pay(db, `p${i}`);
      await flushPush(env, 'https://stats.example.com');
    }
    expect(db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get()).toEqual({ n: 0 });
  });
});

// ---------- Stripe renewals: the invoice is created about an hour before it is charged

describe('Stripe invoice.paid', () => {
  async function deliver(db: DatabaseSync, object: Record<string, unknown>) {
    const { Hono } = await import('hono');
    const { handleStripeWebhook } = await import('../src/worker/payments');
    const { webcrypto: wc } = await import('node:crypto');
    const app = new Hono<any>().post('/api/webhooks/stripe/:siteId', handleStripeWebhook);
    const body = JSON.stringify({ type: 'invoice.paid', data: { object } });
    const t = Math.floor(Date.now() / 1000);
    const key = await wc.subtle.importKey('raw', new TextEncoder().encode('whsec_test'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const mac = new Uint8Array(await wc.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${body}`)));
    const v1 = Array.from(mac, (b) => b.toString(16).padStart(2, '0')).join('');
    return app.request('/api/webhooks/stripe/s1', { method: 'POST', body, headers: { 'stripe-signature': `t=${t},v1=${v1}` } }, { DB: d1(db) } as unknown as Env);
  }

  it('dates a renewal when it was paid, so it is still announced', async () => {
    const db = schemaDb();
    seed(db);
    db.prepare("UPDATE sites SET stripe_webhook_secret = 'whsec_test' WHERE id = 's1'").run();
    const paidAt = Math.floor(Date.now() / 1000);
    const res = await deliver(db, {
      id: 'in_renewal',
      billing_reason: 'subscription_cycle',
      amount_paid: 3900,
      currency: 'eur',
      customer: 'cus_1',
      created: paidAt - 3700,
      status_transitions: { paid_at: paidAt },
    });
    expect(res.status).toBe(200);
    expect((db.prepare("SELECT ts, renewal FROM payments WHERE id = 'in_renewal'").get() as any)).toEqual({ ts: paidAt * 1000, renewal: 1 });
    expect(outbox(db)).toEqual(['in_renewal']);
  });
});
