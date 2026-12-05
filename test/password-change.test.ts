import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import app from '../src/worker';
import { hashPassword, verifyPasswordHash } from '../src/worker/lib/crypto';

const MIGRATIONS = fs.readdirSync(path.join(__dirname, '../migrations')).sort();

function d1(db: DatabaseSync) {
  const exec = (sql: string, ...params: unknown[]) => {
    const stmt = db.prepare(sql);
    const result = stmt.all(...(params as never[]));
    return Array.isArray(result) ? result : [];
  };
  return {
    prepare(sql: string) {
      const bound: Record<string, unknown>[] = [];
      return {
        bind(...params: unknown[]) {
          bound.push(...(params as never[]));
          return this;
        },
        async all() {
          return { results: exec(sql, ...bound) };
        },
        async first() {
          return exec(sql, ...bound)[0] ?? null;
        },
        async run() {
          return { results: exec(sql, ...bound) };
        },
        _all() {
          return { results: exec(sql, ...bound) };
        },
      };
    },
    async batch(list: any[]) {
      return list.map((s) => s._all());
    },
    async exec(sql: string) {
      db.exec(sql);
      return { success: true };
    },
  };
}

function makeEnv(sessionSecret = 'test-secret-that-is-long-enough-32') {
  const db = new DatabaseSync(':memory:');
  for (const f of MIGRATIONS) {
    db.exec(fs.readFileSync(path.join(__dirname, '../migrations', f), 'utf8'));
  }
  return {
    DB: d1(db),
    ASSETS: {} as Fetcher,
    ADMIN_PASSWORD: 'InitialPassphrase123',
    SESSION_SECRET: sessionSecret,
  };
}

const CTX = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const IP = { 'cf-connecting-ip': '1.2.3.4' };

async function call(env: ReturnType<typeof makeEnv>, method: string, url: string, body?: unknown, cookie?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json', ...IP };
  if (cookie) headers.cookie = cookie;
  return app.fetch(new Request(`https://minilytics.example${url}`, { method, headers, body: body ? JSON.stringify(body) : undefined }), env, CTX);
}

async function login(env: ReturnType<typeof makeEnv>, password: string) {
  const res = await call(env, 'POST', '/api/auth/login', { password });
  const cookie = res.headers.get('set-cookie')?.split(';')[0] ?? '';
  return { res, cookie };
}

async function me(env: ReturnType<typeof makeEnv>, cookie: string) {
  return call(env, 'GET', '/api/auth/me', undefined, cookie);
}

describe('password hashing', () => {
  it('hashes and verifies, rejects wrong passwords and tampered hashes', async () => {
    const pepper = 'test-pepper-that-is-long-enough';
    const hash = await hashPassword('Correct Horse Battery Staple', pepper);
    expect(hash).toMatch(/^hmac-sha256\$/);
    expect(await verifyPasswordHash('Correct Horse Battery Staple', hash, pepper)).toBe(true);
    expect(await verifyPasswordHash('wrong password', hash, pepper)).toBe(false);
    // A different pepper (e.g. after SESSION_SECRET rotation) must not verify.
    expect(await verifyPasswordHash('Correct Horse Battery Staple', hash, 'another-pepper')).toBe(false);
    // Corrupted hash must not throw or verify.
    expect(await verifyPasswordHash('Correct Horse Battery Staple', 'hmac-sha256$bad$bad', pepper)).toBe(false);
    expect(await verifyPasswordHash('x', 'not-a-hash', pepper)).toBe(false);
  });
});

describe('password endpoint guards', () => {
  it('still signs in with a short SESSION_SECRET, but refuses to change the password', async () => {
    const env = makeEnv('too-short');
    const { res, cookie } = await login(env, 'InitialPassphrase123');
    expect(res.status).toBe(200);
    const change = await call(env, 'POST', '/api/auth/change-password', { currentPassword: 'InitialPassphrase123', newPassword: 'NewPassphrase456', confirmPassword: 'NewPassphrase456' }, cookie);
    expect(change.status).toBe(500);
  });

  // 10 wrong attempts × the 500 ms delay = ~5 s, so this test needs a longer timeout.
  it('change-password locks out after 10 wrong current passwords', async () => {
    const env = makeEnv();
    const { cookie } = await login(env, 'InitialPassphrase123');
    let last = 0;
    for (let i = 0; i < 11; i++) {
      const res = await call(env, 'POST', '/api/auth/change-password', { currentPassword: 'wrong-password', newPassword: 'NewPassphrase456', confirmPassword: 'NewPassphrase456' }, cookie);
      last = res.status;
    }
    expect(last).toBe(429);
  }, 15000);
});

describe('admin password change flow', () => {
  it('logs in with the ADMIN_PASSWORD secret, changes it, and invalidates old sessions', async () => {
    const env = makeEnv();

    // 1. Login with the initial (env secret) password.
    const { res: loginRes, cookie } = await login(env, 'InitialPassphrase123');
    expect(loginRes.status).toBe(200);
    expect((await (await me(env, cookie)).json() as any).loggedIn).toBe(true);

    // 2. Change password requires a session.
    expect((await call(env, 'POST', '/api/auth/change-password', { currentPassword: 'InitialPassphrase123', newPassword: 'NewPassphrase456', confirmPassword: 'NewPassphrase456' })).status).toBe(401);

    // 3. Wrong current password is rejected and does not change anything.
    expect((await call(env, 'POST', '/api/auth/change-password', { currentPassword: 'nope', newPassword: 'NewPassphrase456', confirmPassword: 'NewPassphrase456' }, cookie)).status).toBe(401);

    // 4. Validation: too short, mismatched, and same-as-current are all rejected.
    expect((await call(env, 'POST', '/api/auth/change-password', { currentPassword: 'InitialPassphrase123', newPassword: 'short', confirmPassword: 'short' }, cookie)).status).toBe(400);
    expect((await call(env, 'POST', '/api/auth/change-password', { currentPassword: 'InitialPassphrase123', newPassword: 'NewPassphrase456', confirmPassword: 'OtherPassphrase789' }, cookie)).status).toBe(400);
    expect((await call(env, 'POST', '/api/auth/change-password', { currentPassword: 'InitialPassphrase123', newPassword: 'InitialPassphrase123', confirmPassword: 'InitialPassphrase123' }, cookie)).status).toBe(400);

    // 5. Successful change.
    const changeRes = await call(env, 'POST', '/api/auth/change-password', { currentPassword: 'InitialPassphrase123', newPassword: 'NewPassphrase456', confirmPassword: 'NewPassphrase456' }, cookie);
    expect(changeRes.status).toBe(200);
    expect((await changeRes.json() as any).ok).toBe(true);

    // 6. The old session is dead.
    expect((await (await me(env, cookie)).json() as any).loggedIn).toBe(false);

    // 7. The old password no longer logs in; the new one does.
    expect((await login(env, 'InitialPassphrase123')).res.status).toBe(401);
    const { res: newLoginRes, cookie: newCookie } = await login(env, 'NewPassphrase456');
    expect(newLoginRes.status).toBe(200);
    expect((await (await me(env, newCookie)).json() as any).loggedIn).toBe(true);

    // 8. Change back to the initial password: the D1 hash still wins over the secret.
    const backRes = await call(env, 'POST', '/api/auth/change-password', { currentPassword: 'NewPassphrase456', newPassword: 'InitialPassphrase123', confirmPassword: 'InitialPassphrase123' }, newCookie);
    expect(backRes.status).toBe(200);
    expect((await (await me(env, newCookie)).json() as any).loggedIn).toBe(false);
    expect((await login(env, 'InitialPassphrase123')).res.status).toBe(200);
  });
});
