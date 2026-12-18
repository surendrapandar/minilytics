import { webcrypto } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it } from 'vitest';
import { forgetAllSites, type AppEnv, type Env } from '../src/worker/env';
import { handleStripeWebhook } from '../src/worker/payments';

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

const SECRET = 'whsec_test_stripe_refunds';
const webhookApp = new Hono<AppEnv>().post('/api/webhooks/stripe/:siteId', handleStripeWebhook);

function seedSite(db: DatabaseSync, id: string, domain: string, currency = 'USD') {
  db.prepare(
    `INSERT INTO sites (id, name, domain, timezone, currency, api_key, stripe_webhook_secret, created_at)
     VALUES (?, ?, ?, 'UTC', ?, ?, ?, 0)`,
  ).run(id, id, domain, currency, `ml_${id}`, SECRET);
}

async function sendStripe(db: DatabaseSync, siteId: string, event: Record<string, unknown>) {
  const body = JSON.stringify(event);
  const t = Math.floor(Date.now() / 1000);
  const key = await webcrypto.subtle.importKey('raw', new TextEncoder().encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await webcrypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${body}`)));
  const v1 = Array.from(mac, (b) => b.toString(16).padStart(2, '0')).join('');
  return webhookApp.request(
    `/api/webhooks/stripe/${siteId}`,
    {
      method: 'POST',
      body,
      headers: { 'stripe-signature': `t=${t},v1=${v1}`, 'content-type': 'application/json' },
    },
    { DB: d1(db) } as unknown as Env,
  );
}

function netRevenue(db: DatabaseSync, siteId: string): number {
  const row = db.prepare('SELECT COALESCE(SUM(amount), 0) AS total FROM payments WHERE site_id = ?').get(siteId) as { total: number };
  return row.total;
}

describe('Stripe charge.refunded', () => {
  beforeEach(() => {
    forgetAllSites();
  });

  // ---- Controls: baseline behaviors that must hold before and after the fix

  it('control: applies in-order partial refunds up to a full refund', async () => {
    const db = schemaDb();
    seedSite(db, 'siteA', 'alpha.example');
    const created = Math.floor(Date.now() / 1000) - 300;

    const pay = await sendStripe(db, 'siteA', {
      type: 'checkout.session.completed',
      created,
      data: { object: { id: 'cs_ctrl_1', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_ctrl_1', amount_total: 10000, currency: 'usd', customer: 'cus_ctrl', created } },
    });
    expect(pay.status).toBe(200);
    expect(netRevenue(db, 'siteA')).toBe(10000);

    await sendStripe(db, 'siteA', {
      type: 'charge.refunded',
      created: created + 60,
      data: { object: { id: 'ch_ctrl_1', payment_intent: 'pi_ctrl_1', amount: 10000, amount_refunded: 3000, currency: 'usd', customer: 'cus_ctrl', created } },
    });
    expect(netRevenue(db, 'siteA')).toBe(7000);

    await sendStripe(db, 'siteA', {
      type: 'charge.refunded',
      created: created + 120,
      data: { object: { id: 'ch_ctrl_1', payment_intent: 'pi_ctrl_1', amount: 10000, amount_refunded: 10000, currency: 'usd', customer: 'cus_ctrl', created } },
    });
    expect(netRevenue(db, 'siteA')).toBe(0);
  });

  it('control: falls back to customer_id for subscription refunds when charge.invoice is omitted', async () => {
    const db = schemaDb();
    seedSite(db, 'siteA', 'alpha.example');
    const created = Math.floor(Date.now() / 1000) - 300;

    await sendStripe(db, 'siteA', {
      type: 'invoice.paid',
      created,
      data: { object: { id: 'in_sub_1', billing_reason: 'subscription_create', amount_paid: 4900, currency: 'usd', customer: 'cus_sub', subscription: 'sub_1', created } },
    });
    expect(netRevenue(db, 'siteA')).toBe(4900);

    await sendStripe(db, 'siteA', {
      type: 'charge.refunded',
      created: created + 60,
      data: { object: { id: 'ch_sub_1', payment_intent: 'pi_sub_unlinked', amount: 4900, amount_refunded: 4900, currency: 'usd', customer: 'cus_sub', created } },
    });
    expect(netRevenue(db, 'siteA')).toBe(0);
  });

  it('control: converts foreign-currency partial and full refunds at the payment rate', async () => {
    const db = schemaDb();
    seedSite(db, 'siteA', 'alpha.example', 'USD');
    const created = Math.floor(Date.now() / 1000) - 300;
    const day = new Date(created * 1000).toISOString().slice(0, 10);
    db.prepare("INSERT INTO fx_rates (day, base, quote, rate) VALUES (?, 'EUR', 'USD', 1.1)").run(day);

    await sendStripe(db, 'siteA', {
      type: 'checkout.session.completed',
      created,
      data: { object: { id: 'cs_eur_1', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_eur_1', amount_total: 1000, currency: 'eur', customer: 'cus_eur', created } },
    });
    expect(netRevenue(db, 'siteA')).toBe(1100);

    await sendStripe(db, 'siteA', {
      type: 'charge.refunded',
      created: created + 60,
      data: { object: { id: 'ch_eur_1', payment_intent: 'pi_eur_1', amount: 1000, amount_refunded: 400, currency: 'eur', customer: 'cus_eur', created } },
    });
    expect(netRevenue(db, 'siteA')).toBe(660);

    await sendStripe(db, 'siteA', {
      type: 'charge.refunded',
      created: created + 120,
      data: { object: { id: 'ch_eur_1', payment_intent: 'pi_eur_1', amount: 1000, amount_refunded: 1000, currency: 'eur', customer: 'cus_eur', created } },
    });
    expect(netRevenue(db, 'siteA')).toBe(0);
  });

  // ---- Regression cases: out-of-order, multi-site, retries & timestamps

  it('does not let an out-of-order or stale partial refund overwrite a larger cumulative refund', async () => {
    const db = schemaDb();
    seedSite(db, 'siteA', 'alpha.example', 'USD');
    const created = Math.floor(Date.now() / 1000) - 300;
    const day = new Date(created * 1000).toISOString().slice(0, 10);
    db.prepare("INSERT INTO fx_rates (day, base, quote, rate) VALUES (?, 'EUR', 'USD', 1.1)").run(day);

    // Same-currency payment ($100)
    await sendStripe(db, 'siteA', {
      type: 'checkout.session.completed',
      created,
      data: { object: { id: 'cs_ooo_1', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_ooo_1', amount_total: 10000, currency: 'usd', customer: 'cus_ooo', created } },
    });

    const tPartial = created + 60;
    const tFull = created + 120;
    // Newer cumulative refund ($100) arrives first
    await sendStripe(db, 'siteA', {
      type: 'charge.refunded',
      created: tFull,
      data: { object: { id: 'ch_ooo_1', payment_intent: 'pi_ooo_1', amount: 10000, amount_refunded: 10000, currency: 'usd', customer: 'cus_ooo', created } },
    });
    // Older partial refund ($30) arrives late / retried
    await sendStripe(db, 'siteA', {
      type: 'charge.refunded',
      created: tPartial,
      data: { object: { id: 'ch_ooo_1', payment_intent: 'pi_ooo_1', amount: 10000, amount_refunded: 3000, currency: 'usd', customer: 'cus_ooo', created } },
    });

    const row = db.prepare("SELECT amount, ts FROM payments WHERE id = 'ch_ooo_1:refund'").get() as { amount: number; ts: number };
    expect(row).toEqual({ amount: -10000, ts: tFull * 1000 });
    expect(netRevenue(db, 'siteA')).toBe(0);

    // Foreign-currency payment (€10 -> $11): €10 full refund arrives before stale €3 partial refund
    await sendStripe(db, 'siteA', {
      type: 'checkout.session.completed',
      created,
      data: { object: { id: 'cs_ooo_eur', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_ooo_eur', amount_total: 1000, currency: 'eur', customer: 'cus_ooo_eur', created } },
    });
    await sendStripe(db, 'siteA', {
      type: 'charge.refunded',
      created: tFull,
      data: { object: { id: 'ch_ooo_eur', payment_intent: 'pi_ooo_eur', amount: 1000, amount_refunded: 1000, currency: 'eur', customer: 'cus_ooo_eur', created } },
    });
    await sendStripe(db, 'siteA', {
      type: 'charge.refunded',
      created: tPartial,
      data: { object: { id: 'ch_ooo_eur', payment_intent: 'pi_ooo_eur', amount: 1000, amount_refunded: 300, currency: 'eur', customer: 'cus_ooo_eur', created } },
    });

    const eurRow = db.prepare("SELECT amount, original_amount, original_currency FROM payments WHERE id = 'ch_ooo_eur:refund'").get() as {
      amount: number;
      original_amount: number;
      original_currency: string;
    };
    expect(eurRow).toEqual({ amount: -1100, original_amount: -1000, original_currency: 'EUR' });
    expect(netRevenue(db, 'siteA')).toBe(0);
  });

  it('does not steal or misattribute a refund across sites sharing one Stripe account', async () => {
    const db = schemaDb();
    seedSite(db, 'siteA', 'alpha.example');
    seedSite(db, 'siteB', 'beta.example');
    const created = Math.floor(Date.now() / 1000) - 300;

    // Same Stripe customer bought $20 on siteB and two $100 purchases on siteA
    await sendStripe(db, 'siteB', {
      type: 'checkout.session.completed',
      created: created - 600,
      data: { object: { id: 'cs_b1', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_siteB', amount_total: 2000, currency: 'usd', customer: 'cus_shared', metadata: { ml_site_id: 'siteB' }, created: created - 600 } },
    });
    await sendStripe(db, 'siteA', {
      type: 'checkout.session.completed',
      created,
      data: { object: { id: 'cs_a1', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_siteA_1', amount_total: 10000, currency: 'usd', customer: 'cus_shared', metadata: { ml_site_id: 'siteA' }, created } },
    });
    await sendStripe(db, 'siteA', {
      type: 'checkout.session.completed',
      created: created + 10,
      data: { object: { id: 'cs_a2', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_siteA_2', amount_total: 10000, currency: 'usd', customer: 'cus_shared', metadata: { ml_site_id: 'siteA' }, created: created + 10 } },
    });

    // Order 1: siteA receives refund for pi_siteA_1 first, then siteB receives the same Stripe event
    const refund1 = {
      type: 'charge.refunded',
      created: created + 60,
      data: { object: { id: 'ch_a1', payment_intent: 'pi_siteA_1', amount: 10000, amount_refunded: 10000, currency: 'usd', customer: 'cus_shared', created } },
    };
    await sendStripe(db, 'siteA', refund1);
    await sendStripe(db, 'siteB', refund1);

    // Order 2: siteB receives refund for pi_siteA_2 first, then siteA receives it
    const refund2 = {
      type: 'charge.refunded',
      created: created + 90,
      data: { object: { id: 'ch_a2', payment_intent: 'pi_siteA_2', amount: 10000, amount_refunded: 10000, currency: 'usd', customer: 'cus_shared', created: created + 10 } },
    };
    await sendStripe(db, 'siteB', refund2);
    await sendStripe(db, 'siteA', refund2);

    // Tagged charge refund without a matching payment_intent/invoice (e.g. subscription) is skipped on other sites
    await sendStripe(db, 'siteA', {
      type: 'invoice.paid',
      created: created + 20,
      data: { object: { id: 'in_siteA_sub', billing_reason: 'subscription_create', amount_paid: 2900, currency: 'usd', customer: 'cus_shared', metadata: { ml_site_id: 'siteA' }, created: created + 20 } },
    });
    const refundSub = {
      type: 'charge.refunded',
      created: created + 120,
      data: { object: { id: 'ch_a_sub', payment_intent: 'pi_unlinked_sub', amount: 2900, amount_refunded: 2900, currency: 'usd', customer: 'cus_shared', metadata: { ml_site_id: 'siteA' }, created: created + 20 } },
    };
    await sendStripe(db, 'siteB', refundSub);
    await sendStripe(db, 'siteA', refundSub);

    expect(netRevenue(db, 'siteA')).toBe(0);
    expect(netRevenue(db, 'siteB')).toBe(2000);
    const refundSites = db.prepare("SELECT id, site_id, amount FROM payments WHERE kind = 'refund' ORDER BY id").all();
    expect(refundSites).toEqual([
      { id: 'ch_a1:refund', site_id: 'siteA', amount: -10000 },
      { id: 'ch_a2:refund', site_id: 'siteA', amount: -10000 },
      { id: 'ch_a_sub:refund', site_id: 'siteA', amount: -2900 },
    ]);
  });

  it('does not re-queue push notifications on duplicate charge.refunded retries', async () => {
    const db = schemaDb();
    seedSite(db, 'siteA', 'alpha.example');
    db.prepare(
      `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, events, created_at)
       VALUES ('sub1', 'admin', 'https://fcm.googleapis.com/fcm/send/dev1', 'pub', 'auth', 'payment,renewal,refund', 0)`,
    ).run();

    const nowSec = Math.floor(Date.now() / 1000);
    const created = nowSec - 300;
    const refundSec = nowSec - 120;

    await sendStripe(db, 'siteA', {
      type: 'checkout.session.completed',
      created,
      data: { object: { id: 'cs_retry_1', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_retry_1', amount_total: 5000, currency: 'usd', customer: 'cus_retry', created } },
    });
    // Clear the payment notification so we only observe refund notifications.
    db.prepare('DELETE FROM push_outbox').run();

    const refundEvent = {
      type: 'charge.refunded',
      created: refundSec,
      data: { object: { id: 'ch_retry_1', payment_intent: 'pi_retry_1', amount: 5000, amount_refunded: 5000, currency: 'usd', customer: 'cus_retry', created } },
    };

    await sendStripe(db, 'siteA', refundEvent);
    expect(db.prepare('SELECT payment_id FROM push_outbox').all()).toEqual([{ payment_id: 'ch_retry_1:refund' }]);

    // Simulate flushPush consuming the outbox, then Stripe retrying the exact same webhook
    db.prepare('DELETE FROM push_outbox').run();
    await sendStripe(db, 'siteA', refundEvent);

    expect(db.prepare('SELECT payment_id FROM push_outbox').all()).toEqual([]);
  });

  it('dates refunds from event.created and skips push notifications for historical replays', async () => {
    const db = schemaDb();
    seedSite(db, 'siteA', 'alpha.example');
    db.prepare(
      `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, events, created_at)
       VALUES ('sub1', 'admin', 'https://fcm.googleapis.com/fcm/send/dev1', 'pub', 'auth', 'payment,renewal,refund', 0)`,
    ).run();

    const nowSec = Math.floor(Date.now() / 1000);
    const oldCreated = nowSec - 7200;
    const oldRefundSec = nowSec - 5400; // 90 minutes ago (outside the 1-hour push freshness window)

    await sendStripe(db, 'siteA', {
      type: 'checkout.session.completed',
      created: oldCreated,
      data: { object: { id: 'cs_old_1', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_old_1', amount_total: 4000, currency: 'usd', customer: 'cus_old', created: oldCreated } },
    });
    db.prepare('DELETE FROM push_outbox').run();

    await sendStripe(db, 'siteA', {
      type: 'charge.refunded',
      created: oldRefundSec,
      data: { object: { id: 'ch_old_1', payment_intent: 'pi_old_1', amount: 4000, amount_refunded: 4000, currency: 'usd', customer: 'cus_old', created: oldCreated } },
    });

    const row = db.prepare("SELECT ts, amount FROM payments WHERE id = 'ch_old_1:refund'").get() as { ts: number; amount: number };
    expect(row).toEqual({ ts: oldRefundSec * 1000, amount: -4000 });
    expect(db.prepare('SELECT payment_id FROM push_outbox').all()).toEqual([]);
  });
});
