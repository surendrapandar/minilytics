import { createHmac } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import app from '../src/worker/index';
import { dodoRecurring, mrrStatement, recurringInterval, recurringPeriod, stripeRecurring } from '../src/worker/mrr';
import { parseRazorpayEvent } from '../src/worker/razorpay';
import { ctxFor, overview, sparklines } from '../src/worker/stats';
import { d1, schemaDb } from './helpers/sqlite-d1';

const DAY = 86_400_000;
const NOW = Date.now();
const secs = (ms: number) => Math.floor(ms / 1000);
const iso = (ms: number) => new Date(ms).toISOString();
const key = Buffer.from('mrr-test-key');
const whsec = 'whsec_' + key.toString('base64');
const ctx = { waitUntil() {}, passThroughOnException() {} } as any;

function setup() {
  const db = schemaDb();
  db.prepare(
    `INSERT INTO sites (id, name, domain, currency, timezone, api_key, dodo_webhook_secret, stripe_webhook_secret, polar_webhook_secret, razorpay_webhook_secret, created_at)
     VALUES ('s1', 'S', 's.dev', 'USD', 'UTC', 'k1', ?, 'whsec_test', ?, 'rzp', 0)`,
  ).run(whsec, whsec);
  const D1 = d1(db);
  const env = { DB: D1, ASSETS: { fetch: async () => new Response('') } } as any;
  const post = async (path: string, body: string, headers: Record<string, string>) => {
    const res = await app.fetch(new Request(`https://a.example${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body }), env, ctx);
    expect(res.status).toBe(200);
  };
  const standard = (provider: string) => async (event: object) => {
    const body = JSON.stringify(event);
    const [id, t] = [`msg_${Math.random()}`, String(secs(Date.now()))];
    const sig = createHmac('sha256', key).update(`${id}.${t}.${body}`).digest('base64');
    await post(`/api/webhooks/${provider}/s1`, body, { 'webhook-id': id, 'webhook-timestamp': t, 'webhook-signature': `v1,${sig}` });
  };
  return {
    db,
    D1,
    dodo: standard('dodo'),
    polar: standard('polar'),
    stripe: async (event: object) => {
      const body = JSON.stringify(event);
      const t = secs(Date.now());
      await post('/api/webhooks/stripe/s1', body, { 'stripe-signature': `t=${t},v1=${createHmac('sha256', 'whsec_test').update(`${t}.${body}`).digest('hex')}` });
    },
    razorpay: async (event: object) => {
      const body = JSON.stringify(event);
      await post('/api/webhooks/razorpay/s1', body, { 'x-razorpay-signature': createHmac('sha256', 'rzp').update(body).digest('hex') });
    },
    api: (body: object) => post('/api/v1/payments', JSON.stringify(body), { authorization: 'Bearer k1' }),
    mrr: async (at = Date.now() + 1000) => (await mrrStatement(D1, ['s1'], at).all<{ mrr: number }>()).results[0]?.mrr ?? 0,
  };
}

const line = (amount: number, start: number, end: number, extra = {}) => ({
  amount,
  period: { start: secs(start), end: secs(end) },
  parent: { type: 'subscription_item_details', subscription_item_details: { proration: false } },
  ...extra,
});
const invoice = (id: string, amount: number, lines: object[], extra = {}) => ({
  type: 'invoice.paid',
  data: {
    object: { id, billing_reason: 'subscription_create', amount_paid: amount, currency: 'usd', customer: 'cus_1', subscription: 'sub_1', created: secs(NOW), lines: { data: lines }, ...extra },
  },
});

describe('billing periods', () => {
  it('counts every calendar month as one month and a year as twelve', () => {
    for (const [a, b, share] of [
      ['2026-02-01', '2026-03-01', 1],
      ['2026-01-01', '2026-02-01', 1],
      ['2026-01-01', '2026-04-01', 1 / 3],
      ['2024-01-01', '2025-01-01', 1 / 12],
    ] as const)
      expect(recurringPeriod(Date.parse(a), Date.parse(b))!.share).toBeCloseTo(share);
    expect(recurringPeriod(Date.parse('2026-01-01'), Date.parse('2026-01-08'))!.share).toBeCloseTo(4.348, 2);
  });
  it('rejects what is not a period', () => {
    expect(recurringPeriod(NOW, NOW)).toBeNull();
    expect(recurringPeriod(NaN, NaN)).toBeNull();
    expect(recurringInterval(NOW, 'fortnight')).toBeNull();
    expect(recurringInterval(NOW, 'month', 0)).toBeNull();
    expect(dodoRecurring(undefined)).toBeNull();
    expect(dodoRecurring([{ starts_at: iso(NOW), ends_at: iso(NOW + 30 * DAY), proration_factor: '0.5' }])).toBeNull();
  });
  it('leaves prorations, one-offs and past usage out of a Stripe invoice', () => {
    const r = stripeRecurring(
      {
        lines: {
          data: [
            line(2000, NOW, NOW + 30 * DAY, { discount_amounts: [{ amount: 500 }] }),
            line(700, NOW, NOW + 20 * DAY, { parent: { subscription_item_details: { proration: true } } }),
            line(300, NOW - 30 * DAY, NOW),
            { amount: 500, period: { start: secs(NOW), end: secs(NOW) }, parent: { invoice_item_details: {} } },
          ],
        },
      },
      NOW,
    )!;
    expect(r.share).toBeCloseTo(1500 / 3000);
  });
  it('reads the older Stripe line format', () => {
    const l = { amount: 12000, type: 'subscription', proration: false, period: { start: secs(NOW), end: secs(NOW + 365 * DAY) } };
    expect(stripeRecurring({ lines: { data: [l] } }, NOW)!.share).toBeCloseTo(1 / 12);
    expect(stripeRecurring({ lines: { data: [{ ...l, proration: true }] } }, NOW)).toBeNull();
  });
});

describe('MRR from webhooks', () => {
  it('Stripe: a yearly plan is a twelfth, also when the checkout arrives first', async () => {
    const t = setup();
    await t.stripe({ type: 'checkout.session.completed', data: { object: { id: 'cs_1', mode: 'subscription', payment_status: 'paid', invoice: 'in_1', subscription: 'sub_1', amount_total: 12000, currency: 'usd', customer: 'cus_1', created: secs(NOW) } } });
    expect(await t.mrr()).toBe(0);
    await t.stripe(invoice('in_1', 12000, [line(12000, NOW, NOW + 365 * DAY)]));
    expect(await t.mrr()).toBe(1000);
  });

  it('Stripe: stops on a full refund, not on a partial one', async () => {
    const t = setup();
    await t.stripe(invoice('in_1', 2000, [line(2000, NOW, NOW + 30 * DAY)]));
    const refund = (n: number) => t.stripe({ type: 'charge.refunded', created: secs(NOW), data: { object: { id: 'ch_1', invoice: 'in_1', customer: 'cus_1', amount_refunded: n, currency: 'usd' } } });
    await refund(500);
    expect(await t.mrr()).toBe(2000);
    await refund(2000);
    expect(await t.mrr()).toBe(0);
  });

  it('Dodo: reads service_periods, and ends with a full refund', async () => {
    const t = setup();
    const pay = { payment_id: 'pay_1', created_at: iso(NOW), total_amount: 1500, currency: 'USD', customer: { customer_id: 'c1', email: 'a@b.c' }, product_cart: [], subscription_id: 'sub_1' };
    await t.dodo({ type: 'payment.succeeded', data: { ...pay, service_periods: [{ subscription_id: 'sub_1', starts_at: iso(NOW), ends_at: iso(NOW + 30 * DAY), proration_factor: '1' }] } });
    await t.dodo({ type: 'payment.succeeded', data: { ...pay, payment_id: 'pay_2', subscription_id: null, service_periods: [] } });
    expect(await t.mrr()).toBe(1500);
    await t.dodo({ type: 'refund.succeeded', data: { refund_id: 'r1', payment_id: 'pay_1', amount: 1500, currency: 'USD', created_at: iso(NOW), customer: {} } });
    expect(await t.mrr()).toBe(0);
  });

  it('Polar: uses the interval, skips plan changes, and ends with a full refund', async () => {
    const t = setup();
    const uid = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    const order = (n: number, extra = {}) => ({
      id: uid(n), created_at: iso(NOW), currency: 'usd', net_amount: 24000, paid: true, refunded_amount: 0, customer_id: uid(8), subscription_id: uid(n + 4),
      billing_reason: 'subscription_create', subscription: { recurring_interval: 'year', recurring_interval_count: 1 }, ...extra,
    });
    await t.polar({ type: 'order.paid', timestamp: iso(NOW), data: order(1) });
    await t.polar({ type: 'order.paid', timestamp: iso(NOW), data: order(2, { billing_reason: 'subscription_update' }) });
    expect(await t.mrr()).toBe(2000);
    await t.polar({ type: 'order.refunded', timestamp: iso(NOW), data: order(1, { refunded_amount: 24000 }) });
    expect(await t.mrr()).toBe(0);
  });

  it('Razorpay: fills in the subscription when payment.captured came first', async () => {
    const t = setup();
    const payment = { entity: { id: 'pay_1', amount: 900, currency: 'USD', status: 'captured', created_at: secs(NOW) } };
    const charged = { event: 'subscription.charged', payload: { payment, subscription: { entity: { id: 'sub_1', current_start: secs(NOW), current_end: secs(NOW + 30 * DAY) } } } };
    expect(parseRazorpayEvent(charged)).toMatchObject({ payment: { recurring: { share: 1 } } });
    await t.razorpay({ event: 'payment.captured', payload: { payment } });
    await t.razorpay(charged);
    expect(await t.mrr()).toBe(900);
    expect(t.db.prepare('SELECT subscription_id FROM payments').get()).toEqual({ subscription_id: 'sub_1' });
  });

  it('API: counts payments with an interval only', async () => {
    const t = setup();
    await t.api({ transaction_id: 'a', amount: 30, interval: 'month', interval_count: 3, subscription_id: 'x' });
    await t.api({ transaction_id: 'b', amount: 99 });
    expect(await t.mrr()).toBe(1000);
    await t.api({ transaction_id: 'a', amount: 30, refunded: true });
    expect(await t.mrr()).toBe(0);
  });
});

describe('MRR over time', () => {
  const add = (db: DatabaseSync, id: string, sub: string, ago: number, amount: number, share = 1) =>
    db.prepare(`INSERT INTO payments (id, site_id, provider, ts, amount, currency, subscription_id, mrr_until, mrr_share) VALUES (?, 's1', 'api', ?, ?, 'USD', ?, ?, ?)`)
      .run(id, NOW - ago * DAY, amount, sub, NOW - ago * DAY + (30 / share + 3) * DAY, share);

  it('takes the latest payment of each subscription, and drops lapsed ones', async () => {
    const { db, D1, mrr } = setup();
    add(db, 'a1', 'a', 32, 1000);
    add(db, 'a2', 'a', 2, 3000); // renewed at a higher price, inside the first one's grace
    add(db, 'b1', 'b', 40, 5000); // cancelled
    add(db, 'c1', 'c', 100, 12000, 1 / 12);
    expect(await mrr()).toBe(4000);
    expect(await mrr(NOW - 30 * DAY)).toBe(7000);

    const site = { id: 's1', currency: 'USD', timezone: 'UTC', created_at: 0 } as any;
    expect((await overview(ctxFor(D1, site, { period: '30d' }))).mrr).toMatchObject({ current: 4000 });
    expect((await overview(ctxFor(D1, site, { period: '30d', filters: '{"country":"FR"}' }))).mrr).toBeNull();
    expect((await sparklines(D1, ['s1'], '24h'))[0].mrr).toBe(4000);
  });

  it('is read through its own index', () => {
    const { db } = setup();
    let sql = '';
    mrrStatement({ prepare: (s: string) => ((sql = s), { bind() {} }) } as any, ['s1', 's2'], NOW);
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all('s1', 's2', NOW, NOW).map((r) => String(r.detail));
    expect(plan.some((d) => /SEARCH payments USING INDEX payments_mrr/.test(d))).toBe(true);
  });
});

it('the migration reads the period of older subscriptions from their payments', async () => {
  const db = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const run = (f: string) => db.exec(readFileSync(new URL(f, dir), 'utf8'));
  files.filter((f) => f < '0025').forEach(run);
  const pay = (id: string, sub: string | null, ago: number, amount: number) =>
    db.prepare("INSERT INTO payments (id, site_id, provider, ts, amount, currency, subscription_id) VALUES (?, 's1', 'dodo', ?, ?, 'USD', ?)").run(id, NOW - ago * DAY, amount, sub);
  pay('m1', 'month', 35, 1000);
  pay('m2', 'month', 5, 1000);
  pay('y1', 'year', 375, 12000);
  pay('y2', 'year', 10, 12000);
  pay('one', 'single', 3, 700); // unknown until it renews
  pay('odd1', 'odd', 15, 800);
  pay('odd2', 'odd', 2, 800);
  pay('buy', null, 1, 5000);
  run(files.find((f) => f.startsWith('0025'))!);
  expect((await mrrStatement(d1(db), ['s1'], NOW).all<{ mrr: number }>()).results[0].mrr).toBe(2000);
});
