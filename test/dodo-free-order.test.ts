import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import app from '../src/worker/index';
import { d1, schemaDb } from './helpers/sqlite-d1';

/** A 100%-discount Dodo order is a free order, not a purchase: it must not count towards purchases or conversion rate. */

const key = Buffer.from('dodo-test-key');
const secret = 'whsec_' + key.toString('base64');
const ctx = { waitUntil() {}, passThroughOnException() {} } as any;

/** site1, and with `twoSites` a second Dodo site of the same owner, so a new product's owner isn't known up front. */
function setup({ twoSites = false } = {}) {
  const db = schemaDb();
  const addSite = (id: string) =>
    db.prepare("INSERT INTO sites (id, name, domain, currency, api_key, dodo_webhook_secret, owner_id, created_at) VALUES (?, 'Shop', ?, 'USD', ?, ?, 'owner1', 0)").run(id, `${id}.example`, `key_${id}`, secret);
  addSite('site1');
  if (twoSites) addSite('site2');
  db.prepare("INSERT INTO visitors (site_id, id, first_seen) VALUES ('site1', 'v1', 0)").run();
  const env = { DB: d1(db), ASSETS: { fetch: async () => new Response('') } } as any;
  const send = async (data: Record<string, unknown>) => {
    const body = JSON.stringify({ type: 'payment.succeeded', timestamp: '2026-11-24T12:00:00Z', data });
    const id = `msg_${Math.random().toString(36).slice(2)}`;
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64');
    const res = await app.fetch(
      new Request('https://analytics.example/api/webhooks/dodo/site1', {
        method: 'POST',
        headers: { 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': `v1,${sig}`, 'Content-Type': 'application/json' },
        body,
      }),
      env,
      ctx,
    );
    expect(res.status).toBe(200);
  };
  const ids = (sql: string) => db.prepare(sql).all().map((r) => Object.values(r)[0]);
  return {
    send,
    visitorOf: (id: string) => db.prepare('SELECT visitor_id, renewal FROM payments WHERE id = ?').get(id) as { visitor_id: string | null; renewal: number },
    purchases: () => ids("SELECT id FROM payments WHERE kind = 'payment' ORDER BY id"),
    pending: () => ids('SELECT payment_id FROM pending_payments'),
    owned: () => ids("SELECT product_id FROM dodo_products WHERE site_id = 'site1'"),
  };
}

const order = (id: string, total: number, extra: Record<string, unknown> = {}) => ({
  payment_id: id,
  created_at: '2026-11-24T12:00:00Z',
  total_amount: total,
  currency: 'USD',
  tax: 0,
  settlement_amount: total,
  settlement_currency: 'USD',
  customer: { customer_id: 'cus_1', email: 'a@b.c', name: 'A' },
  product_cart: [],
  ...extra,
});

describe('Dodo free orders', () => {
  it('records a paid order but not a 100%-discount one', async () => {
    const { send, purchases } = setup();
    await send(order('pay_paid', 499));
    await send(order('pay_free', 0));
    expect(purchases()).toEqual(['pay_paid']);
  });

  it('still records a free first subscription payment, which later renewals are matched to', async () => {
    const { send, purchases } = setup();
    await send(order('pay_trial', 0, { subscription_id: 'sub_1' }));
    expect(purchases()).toEqual(['pay_trial']);
  });

  it('reads the subscription from subscription_ids too', async () => {
    const { send, purchases } = setup();
    await send(order('pay_trial', 0, { subscription_ids: ['sub_1'] }));
    expect(purchases()).toEqual(['pay_trial']);
  });

  it('credits a later paid order without metadata to the visitor who took the free one', async () => {
    const { send, purchases, visitorOf } = setup();
    await send(order('pay_free', 0, { metadata: { ml_visitor_id: 'v1' } }));
    await send(order('pay_paid', 900));
    expect(purchases()).toEqual(['pay_paid']);
    expect({ ...visitorOf('pay_paid') }).toEqual({ visitor_id: 'v1', renewal: 0 });
  });

  it('still learns which site sells the product, releasing a paid order waiting on it', async () => {
    const { send, purchases, pending, owned } = setup({ twoSites: true });
    const cart = { product_cart: [{ product_id: 'pdt_new', quantity: 1 }] };
    await send(order('pay_paid', 900, cart));
    expect(pending()).toEqual(['pay_paid']);
    await send(order('pay_free', 0, { ...cart, metadata: { ml_visitor_id: 'v1' } }));
    expect(owned()).toEqual(['pdt_new']);
    expect(purchases()).toEqual(['pay_paid']);
  });

  it('does not queue a free order for a product no site has claimed yet', async () => {
    const { send, purchases, pending } = setup({ twoSites: true });
    await send(order('pay_free', 0, { product_cart: [{ product_id: 'pdt_new', quantity: 1 }] }));
    expect(pending()).toEqual([]);
    expect(purchases()).toEqual([]);
  });
});
