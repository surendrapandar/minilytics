import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import app from '../src/worker/index';
import { d1, schemaDb } from './helpers/sqlite-d1';

/**
 * With adaptive currency, a buyer paying CA$9.90 also pays Dodo's 2-4% FX fee, so Dodo settles less in USD than
 * the charge is worth. Dodo's Gross Volume counts the charge, so revenue converts the charge, and uses the
 * settlement only when no rate is available.
 */

const key = Buffer.from('dodo-test-key');
const secret = 'whsec_' + key.toString('base64');
const ctx = { waitUntil() {}, passThroughOnException() {} } as any;

function stubRates(rates: Record<string, number>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const m = String(url).match(/frankfurter\.dev\/v1\/[\d-]+\?from=(\w+)&to=(\w+)/);
      const r = m ? rates[`${m[1]}>${m[2]}`] : undefined;
      return r ? new Response(JSON.stringify({ rates: { [m![2]]: r } })) : new Response('{}', { status: 404 });
    }),
  );
}
afterEach(() => vi.unstubAllGlobals());

async function record(data: Record<string, unknown>) {
  const db = schemaDb();
  db.prepare("INSERT INTO sites (id, name, domain, currency, api_key, dodo_webhook_secret, created_at) VALUES ('site1', 'Shop', 'shop.example', 'USD', 'key_site1', ?, 0)").run(secret);
  const env = { DB: d1(db), ASSETS: { fetch: async () => new Response('') } } as any;
  const body = JSON.stringify({ type: 'payment.succeeded', timestamp: '2026-11-24T12:00:00Z', data });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = createHmac('sha256', key).update(`msg_1.${ts}.${body}`).digest('base64');
  const res = await app.fetch(
    new Request('https://analytics.example/api/webhooks/dodo/site1', {
      method: 'POST',
      headers: { 'webhook-id': 'msg_1', 'webhook-timestamp': ts, 'webhook-signature': `v1,${sig}`, 'Content-Type': 'application/json' },
      body,
    }),
    env,
    ctx,
  );
  expect(res.status).toBe(200);
  return db.prepare('SELECT amount, currency, original_amount, original_currency FROM payments').get();
}

const cad = {
  payment_id: 'pay_cad',
  created_at: '2026-11-24T12:00:00Z',
  total_amount: 990,
  currency: 'CAD',
  tax: 102,
  settlement_amount: 671,
  settlement_currency: 'USD',
  customer: { customer_id: 'cus_1', email: 'a@b.c', name: 'A' },
  product_cart: [],
};

describe('a Dodo payment charged in another currency and settled in the site currency', () => {
  it('converts the charge, as Dodo Gross Volume does, not the smaller settlement', async () => {
    stubRates({ 'CAD>USD': 0.698 });
    // CA$9.90 x 0.698 = $6.91 (settled $6.71 after the buyer's FX fee)
    expect(await record(cad)).toEqual({ amount: 691, currency: 'USD', original_amount: 990, original_currency: 'CAD' });
  });

  it('uses the settlement when no rate is available', async () => {
    stubRates({});
    expect(await record(cad)).toMatchObject({ amount: 671, currency: 'USD' });
  });
});
