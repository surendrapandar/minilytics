import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import app from '../src/worker';
import { signToken } from '../src/worker/lib/crypto';

/** Who may open which site through the API. The login and the site are looked up together, so neither may leak without the other. */

const SECRET = 'test-secret-that-is-long-enough-32';
let db: DatabaseSync;
let queries: string[];

function d1() {
  const stmt = (sql: string, params: any[] = []): any => {
    const exec = () => (queries.push(sql), db.prepare(sql).all(...params));
    return {
      bind: (...p: any[]) => stmt(sql, p),
      all: async () => ({ results: exec() }),
      first: async () => exec()[0] ?? null,
      run: async () => ({ results: exec() }),
      _all: () => ({ results: exec() }),
    };
  };
  return { prepare: (sql: string) => stmt(sql), batch: async (list: any[]) => list.map((s) => s._all()) };
}

const hosted = { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret', ADMIN_EMAILS: 'boss@example.com' };
const cookie = async (subject: string, { version = 0, expires = Date.now() + 60_000, secret = SECRET } = {}) =>
  `ml_auth=${encodeURIComponent(await signToken(secret, `${subject}.${version}.${expires}`))}`;
const get = async (path: string, as: string | null, env: object = hosted) => {
  const res = await app.fetch(
    new Request(`https://a.example.com${path}`, as ? { headers: { cookie: as } } : undefined),
    { DB: d1(), SESSION_SECRET: SECRET, ASSETS: {}, ...env } as any,
    { waitUntil() {}, passThroughOnException() {} } as any,
  );
  return { status: res.status, body: (await res.json()) as any };
};

beforeEach(() => {
  db = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(f, dir), 'utf8'));
  for (const [id, email] of [['ann', 'ann@example.com'], ['bob', 'bob@example.com'], ['boss', 'boss@example.com']])
    db.prepare("INSERT INTO users (id, google_sub, email, created_at, plan_status) VALUES (?, ?, ?, 0, 'active')").run(id, id, email);
  for (const [id, owner] of [['annsite', 'ann'], ['bobsite', 'bob'], ['oldsite', null]])
    db.prepare('INSERT INTO sites (id, name, domain, api_key, created_at, owner_id) VALUES (?, ?, ?, ?, 0, ?)').run(id, id, 'example.com', `key-${id}`, owner);
  queries = [];
});

describe('hosted accounts', () => {
  it.each([
    ['u:ann', 'annsite', 200],
    ['u:ann', 'bobsite', 404],
    ['u:ann', 'oldsite', 404], // no owner: the admin's
    ['u:boss', 'oldsite', 200],
    ['u:boss', 'annsite', 404],
    ['u:ann', 'missing', 404],
    ['u:gone', 'annsite', 401],
    ['admin', 'annsite', 401], // the self-hosted session means nothing here
  ])('%s opening %s gets %i', async (subject, site, status) => {
    for (const path of ['', '/overview', '/breakdown?dim=page', '/customers']) {
      const r = await get(`/api/sites/${site}${path}`, await cookie(subject));
      expect([path, r.status]).toEqual([path, status]);
      if (status !== 200) expect(Object.keys(r.body)).toEqual(['error']);
    }
  });

  it.each([
    ['no cookie', async () => null],
    ['a forged cookie', () => cookie('u:ann', { secret: 'another-secret-another-secret-123' })],
    ['an expired cookie', () => cookie('u:ann', { expires: Date.now() - 1 })],
  ])('with %s nothing is read from the database', async (_n, make) => {
    expect((await get('/api/sites/annsite', await make())).status).toBe(401);
    expect(queries).toEqual([]);
  });

  it('lists only the sites of the account', async () => {
    const r = await get('/api/sites', await cookie('u:ann'));
    expect(r.body.map((s: any) => s.id)).toEqual(['annsite']);
  });

  it('looks the user and the site up once each', async () => {
    await get('/api/sites/annsite', await cookie('u:ann'));
    expect(queries).toHaveLength(2);
  });
});

describe('self-hosted', () => {
  it('opens every site, until the password changes', async () => {
    const as = await cookie('admin');
    expect((await get('/api/sites/bobsite', as, {})).status).toBe(200);
    db.exec("INSERT INTO auth_settings (key, value) VALUES ('admin_password_version', '1')");
    expect((await get('/api/sites/bobsite', as, {})).status).toBe(401);
  });
});

it('converts payments left in another currency before showing the overview', async () => {
  const now = Date.now();
  db.prepare("INSERT INTO payments (id, site_id, provider, ts, amount, currency) VALUES ('p1', 'annsite', 'api', ?, 1000, 'EUR')").run(now - 1000);
  const day = new Date(now - 1000).toISOString().slice(0, 10);
  db.prepare("INSERT INTO fx_rates (day, base, quote, rate) VALUES (?, 'EUR', 'USD', 2)").run(day);
  const r = await get('/api/sites/annsite/overview?period=7d', await cookie('u:ann'));
  expect(r.body.current.revenue).toBe(2000);
});
