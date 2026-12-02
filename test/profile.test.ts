import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { cleanName, displayName, setDisplayName } from '../src/worker/profile';

function d1(db: DatabaseSync): D1Database {
  const stmt = (sql: string, params: any[] = []): any => ({
    bind: (...p: any[]) => stmt(sql, p),
    first: async () => db.prepare(sql).get(...params) ?? null,
    run: async () => db.prepare(sql).run(...params),
  });
  return { prepare: (sql: string) => stmt(sql) } as unknown as D1Database;
}

function schemaDb() {
  const db = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(f, dir), 'utf8'));
  return d1(db);
}

describe('cleanName', () => {
  it('trims and collapses whitespace', () => expect(cleanName('  Ada   Lovelace \n')).toBe('Ada Lovelace'));
  it('treats blank and null as clearing the name', () => {
    expect(cleanName('   ')).toBeNull();
    expect(cleanName(null)).toBeNull();
  });
  it('drops control characters', () => expect(cleanName('Ada\u0000\u0007')).toBe('Ada'));
  it('refuses non-strings and overlong names', () => {
    expect(cleanName(42)).toBeUndefined();
    expect(cleanName(undefined)).toBeUndefined();
    expect(cleanName('x'.repeat(41))).toBeUndefined();
    expect(cleanName('x'.repeat(40))).toBe('x'.repeat(40));
  });
});

describe('display name', () => {
  it('is null until set, then follows each change', async () => {
    const db = schemaDb();
    expect(await displayName(db, 'admin')).toBeNull();
    await setDisplayName(db, 'admin', 'Ada');
    expect(await displayName(db, 'admin')).toBe('Ada');
    await setDisplayName(db, 'admin', null);
    expect(await displayName(db, 'admin')).toBeNull();
  });
  it('keeps one name per owner', async () => {
    const db = schemaDb();
    await setDisplayName(db, 'admin', 'Ada');
    await setDisplayName(db, 'u1', 'Grace');
    expect(await displayName(db, 'admin')).toBe('Ada');
    expect(await displayName(db, 'u1')).toBe('Grace');
  });
  it('reads as unset on a database without the table', async () => {
    expect(await displayName(d1(new DatabaseSync(':memory:')), 'admin')).toBeNull();
  });
});
