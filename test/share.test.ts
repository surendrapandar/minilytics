import { describe, expect, it } from 'vitest';
import type { Site } from '../src/worker/env';
import { anonymizeOverview, anonymizeRealtime, newShareToken, sharedSite } from '../src/worker/share';

describe('public dashboards', () => {
  it('only exposes harmless site fields', () => {
    const site: Site = {
      id: 'abc', name: 'ShipKit', domain: 'shipkit.dev', timezone: 'UTC', currency: 'USD', api_key: 'ml_secret',
      dodo_webhook_secret: 'whsec_1', stripe_webhook_secret: 'whsec_2', polar_webhook_secret: 'whsec_3', created_at: 1, share_token: 'tok',
    };
    expect(sharedSite(site)).toEqual({ id: 'abc', name: 'ShipKit', domain: 'shipkit.dev', timezone: 'UTC', currency: 'USD', created_at: 1 });
  });

  it('strips customer names and visitor links from the chart', () => {
    const o = anonymizeOverview({ series: [{ customers: [{ id: 'p1', visitor: 'v1', name: 'jane@acme.com', amount: 100 }] }] });
    expect(o.series[0].customers[0]).toEqual({ id: 'p1', visitor: null, name: null, amount: 100 });
  });

  it('strips names and emails from the live map', () => {
    const r = anonymizeRealtime({
      visitors: [{ visitor_id: 'v1', name: 'Jane', email: 'jane@acme.com', country: 'FR' }],
      feed: [{ id: 'p1', name: 'jane@acme.com', amount: 5 }],
    });
    expect(r.visitors[0]).toEqual({ visitor_id: 'v1', name: null, email: null, country: 'FR' });
    expect(r.feed[0]).toEqual({ id: 'p1', name: null, amount: 5 });
  });

  it('issues long random tokens', () => {
    const t = newShareToken();
    expect(t).toMatch(/^[a-z0-9]{32}$/);
    expect(newShareToken()).not.toBe(t);
  });
});
