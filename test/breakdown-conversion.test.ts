import { beforeAll, describe, expect, it } from 'vitest';
import { fmtConversion } from '../src/dashboard/lib/format';
import type { User } from '../src/worker/auth';
import type { Env, Site } from '../src/worker/env';
import { handleRpc } from '../src/worker/mcp';
import { recordPayment } from '../src/worker/payments';
import { breakdown, ctxFor, overview } from '../src/worker/stats';
import { d1, schemaDb } from './helpers/sqlite-d1';

/**
 * A renewal is revenue but not a conversion: the breakdown tables must count first purchases, like the overview.
 * The period is 10 to 16 November. Expected values are worked out by hand from the list in beforeAll.
 */

const PERIOD = { period: 'custom', from: '2026-11-10', to: '2026-11-16' };
const OLD = Date.parse('2026-09-01T12:00:00Z');
const day = (d: number) => Date.parse(`2026-11-${d}T12:00:00Z`);
const site = { id: 's1', domain: 'shop.test', name: 'Shop', timezone: 'UTC', currency: 'USD', created_at: OLD - 86_400_000 } as Site;

const lite = schemaDb();
const db = d1(lite);
const ctx = (filters?: Record<string, string>) => ctxFor(db, site, { ...PERIOD, filters: filters && JSON.stringify(filters) });

let n = 0;
function visit(visitor: string, source: string, at: number, path = '/') {
  const id = `ses${++n}`;
  lite
    .prepare("INSERT INTO sessions (id, site_id, visitor_id, started_at, last_seen_at, channel, source, pageviews) VALUES (?, 's1', ?, ?, ?, ?, ?, 1)")
    .run(id, visitor, at, at, source === 'Direct' ? 'Direct' : 'Referral', source);
  const event = lite.prepare("INSERT INTO events (site_id, session_id, visitor_id, ts, type, name, path) VALUES ('s1', ?, ?, ?, ?, ?, ?)");
  event.run(id, visitor, at, 'pageview', null, path);
  if (path !== '/app') return;
  event.run(id, visitor, at + 1, 'goal', 'open_app', path);
  event.run(id, visitor, at + 2, 'outbound', 'https://docs.test/', path);
}
/** The way a webhook records it: only the first payment names the visitor, later ones are matched by the customer. */
const pay = (visitor: string, ts: number, amount: number, first = false) =>
  recordPayment(db, site, {
    id: `pay${++n}`, provider: 'stripe', ts, amount, kind: amount < 0 ? 'refund' : 'payment', currency: 'USD',
    customerId: `cus_${visitor}`, visitorId: first ? visitor : null,
  });

beforeAll(async () => {
  lite.prepare("INSERT INTO sites (id, domain, name, timezone, currency, api_key, created_at) VALUES ('s1', 'shop.test', 'Shop', 'UTC', 'USD', 'k', ?)").run(site.created_at);

  // Came from X and subscribed in September; renews in the period, and opens the app directly.
  visit('subscriber', 'X', OLD);
  await pay('subscriber', OLD, 1000, true);
  visit('subscriber', 'Direct', day(11), '/app');
  await pay('subscriber', day(12), 1000);
  // Same, but in the period there is only a refund.
  visit('leaver', 'X', OLD);
  await pay('leaver', OLD, 1000, true);
  visit('leaver', 'Direct', day(11), '/app');
  await pay('leaver', day(12), -1000);
  // Comes from X in the period: buys, and pays again within it.
  visit('buyer', 'X', day(11));
  await pay('buyer', day(11) + 1000, 1000, true);
  visit('buyer', 'X', day(12), '/app');
  await pay('buyer', day(15), 1000);
  // Comes from X in the period: buys, then gets the money back.
  visit('refunded', 'X', day(11));
  await pay('refunded', day(11) + 1000, 1000, true);
  await pay('refunded', day(13), -1000);
  // Come from X and buy nothing.
  visit('looker1', 'X', day(11));
  visit('looker2', 'X', day(11));
  // Control without renewals: four people from Google, one buys.
  for (const v of ['g1', 'g2', 'g3', 'g4']) visit(v, 'Google', day(13));
  await pay('g1', day(13) + 1000, 2500, true);
  // Came from Reddit in September, buys for the first time in the period.
  visit('late', 'Reddit', OLD);
  await pay('late', day(14), 1200, true);
});

const row = async (dim: string, label: string | null, filters?: Record<string, string>) => {
  const r = (await breakdown(ctx(filters), dim)).find((x) => x.label === label)!;
  return { visitors: r.visitors, revenue: r.revenue, customers: r.customers, newCustomers: r.newCustomers, conversion: fmtConversion(r) };
};

describe('conversion rate of a breakdown row', () => {
  it('records the renewals as such, credited to the first visit', () => {
    expect(lite.prepare("SELECT p.visitor_id AS v, s.source FROM payments p JOIN sessions s ON s.id = p.session_id WHERE p.renewal = 1 ORDER BY v").all().map((r) => ({ ...r }))).toEqual([
      { v: 'buyer', source: 'X' },
      { v: 'subscriber', source: 'X' },
    ]);
  });

  it('leaves renewals out, but keeps their revenue', async () => {
    // Buyer and refunded of 4 visitors; the subscriber's renewal adds revenue only. 1000 - 1000 + 2000 + 0.
    expect(await row('source', 'X')).toEqual({ visitors: 4, revenue: 2000, customers: 3, newCustomers: 2, conversion: '50.0%' });
  });

  it('is unchanged where nothing renewed', async () => {
    expect(await row('source', 'Google')).toEqual({ visitors: 4, revenue: 2500, customers: 1, newCustomers: 1, conversion: '25.0%' });
    expect(await row('source', 'Direct')).toEqual({ visitors: 2, revenue: 0, customers: 0, newCustomers: 0, conversion: '0.0%' });
  });

  it('has no rate for a source that sold without a visit in the period', async () => {
    expect(await row('source', 'Reddit')).toEqual({ visitors: 0, revenue: 1200, customers: 1, newCustomers: 1, conversion: '—' });
  });

  it.each([
    ['page', '/app'],
    ['goal', 'open_app'],
    ['exit_link', 'https://docs.test/'],
  ])('leaves renewals and refunds out by %s too', async (dim, label) => {
    // Subscriber, leaver and buyer did it; only the buyer first paid in the period. 1000 - 1000 + 2000.
    expect(await row(dim, label)).toEqual({ visitors: 3, revenue: 2000, customers: 3, newCustomers: 1, conversion: '33.3%' });
  });

  it('counts first purchases by page', async () => {
    // Buyer, refunded and g1 of 8 visitors. 2000 + 0 + 2500.
    expect(await row('page', '/')).toEqual({ visitors: 8, revenue: 4500, customers: 3, newCustomers: 3, conversion: '37.5%' });
  });

  it('is the rate the overview shows after clicking the row', async () => {
    const { current } = await overview(ctx({ source: 'X' }));
    expect([current.visitors, current.customers, current.conversionRate, current.revenue]).toEqual([4, 2, 0.5, 2000]);
    // The other tables, once filtered by X.
    expect(await row('channel', 'Referral', { source: 'X' })).toEqual(await row('source', 'X'));
  });

  it('reaches AI assistants with the row', async () => {
    const user = { id: 'admin', admin: true, paid: true } as User;
    const r: any = await handleRpc({ DB: db } as Env, user, {
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_breakdown', arguments: { site: 'shop.test', dimension: 'source', ...PERIOD } },
    }, 'test');
    expect(JSON.parse(r.result.content[0].text).rows[0]).toMatchObject({ label: 'X', visitors: 4, revenue: 20, customers: 3, newCustomers: 2 });
  });
});
