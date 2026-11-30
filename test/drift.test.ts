import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  SnapshotFormatError,
  diffSnapshots,
  formatJson,
  formatText,
  openSqliteReadOnly,
  parseSnapshot,
  redactSecrets,
  serializeSnapshot,
  sqliteAdapter,
  type SchemaSnapshot,
} from '../src/index.js';
import { main } from '../src/cli.js';
import { BASE_DDL, disposableDb } from './fixture.js';

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((c) => c()));

async function snapshotOf(ddl: string): Promise<SchemaSnapshot> {
  const { file, cleanup } = disposableDb(ddl);
  cleanups.push(cleanup);
  const db = await openSqliteReadOnly(file);
  try {
    return await sqliteAdapter(db).introspect();
  } finally {
    db.close();
  }
}

function io() {
  const buf = { out: '', err: '' };
  return { buf, io: { out: (s: string) => void (buf.out += s), err: (s: string) => void (buf.err += s) } };
}

describe('sqlite adapter', () => {
  it('captures columns, indexes, foreign keys and unsupported metadata', async () => {
    const s = await snapshotOf(BASE_DDL);
    expect(s.engine).toBe('sqlite');
    const users = s.tables.find((t) => t.name === 'users')!;
    expect(users.columns.map((c) => [c.name, c.type, c.nullable, c.primaryKey])).toEqual([
      ['created_at', 'text', false, 0],
      ['email', 'text', false, 0],
      ['id', 'integer', false, 1],
      ['name', 'varchar(100)', true, 0],
    ]);
    expect(users.columns.find((c) => c.name === 'created_at')!.default).toBe('CURRENT_TIMESTAMP');
    expect(users.indexes).toEqual([{ name: 'users_email', columns: ['email'], unique: true, partial: false }]);
    const posts = s.tables.find((t) => t.name === 'posts')!;
    expect(posts.foreignKeys).toEqual([{ columns: ['user_id'], table: 'users', references: ['id'], onUpdate: 'NO ACTION', onDelete: 'CASCADE' }]);
    expect(posts.unsupported).toEqual(['check-constraint']);
  });

  it('is read-only and does not modify the database file', async () => {
    const { file, cleanup } = disposableDb(BASE_DDL);
    cleanups.push(cleanup);
    const before = readFileSync(file);
    const db = await openSqliteReadOnly(file);
    await sqliteAdapter(db).introspect();
    expect(() => (db as unknown as { exec(s: string): void }).exec('CREATE TABLE x (a)')).toThrow(/readonly/i);
    db.close();
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(statSync(file).size).toBe(before.length);
  });
});

describe('diffSnapshots', () => {
  it('identical snapshots yield an empty diff', async () => {
    const a = await snapshotOf(BASE_DDL);
    const b = await snapshotOf(BASE_DDL);
    expect(diffSnapshots(a, b)).toEqual({ changes: [], counts: { breaking: 0, 'potentially-breaking': 0, safe: 0, info: 0 } });
    expect(formatText(diffSnapshots(a, b))).toBe('No schema drift detected.\n');
  });

  it('classifies drift deterministically', async () => {
    const expected = await snapshotOf(BASE_DDL);
    const actual = await snapshotOf(`
      CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT, name TEXT, tenant TEXT NOT NULL, nickname TEXT, created_at TEXT NOT NULL DEFAULT '0');
      CREATE INDEX users_email ON users(email);
      CREATE UNIQUE INDEX users_tenant ON users(tenant);
      CREATE TABLE audit (id INTEGER PRIMARY KEY);
      CREATE TRIGGER audit_users AFTER INSERT ON users BEGIN INSERT INTO audit(id) VALUES (NULL); END;
    `);
    const r = diffSnapshots(expected, actual);
    expect(r.changes.map((c) => [c.table, c.object ?? '', c.kind, c.severity])).toEqual([
      ['audit', '', 'table-unexpected', 'safe'],
      ['posts', '', 'table-missing', 'breaking'],
      ['users', 'created_at', 'column-default', 'info'],
      ['users', 'email', 'column-nullability', 'potentially-breaking'],
      ['users', 'name', 'column-type', 'breaking'],
      ['users', 'nickname', 'column-unexpected', 'safe'],
      ['users', 'tenant', 'column-unexpected', 'potentially-breaking'],
      ['users', 'trigger:audit_users', 'unsupported-metadata', 'info'],
      ['users', 'users_email', 'index-changed', 'potentially-breaking'],
      ['users', 'users_tenant', 'index-unexpected', 'potentially-breaking'],
    ]);
    expect(r.counts).toEqual({ breaking: 2, 'potentially-breaking': 4, safe: 2, info: 2 });
    const reversed = diffSnapshots({ ...expected, tables: [...expected.tables].reverse() }, { ...actual, tables: [...actual.tables].reverse() });
    expect(reversed).toEqual(r);
    expect(JSON.parse(formatJson(r)).changes).toHaveLength(10);
  });

  it('detects missing columns, indexes and foreign keys', async () => {
    const expected = await snapshotOf(BASE_DDL);
    const actual = await snapshotOf(BASE_DDL.replace('CREATE UNIQUE INDEX users_email ON users(email);', '').replace('REFERENCES users(id) ON DELETE CASCADE', '').replace('title TEXT NOT NULL,', ''));
    expect(diffSnapshots(expected, actual).changes.map((c) => c.kind)).toEqual(['foreign-key-missing', 'column-missing', 'index-missing']);
  });
});

describe('snapshots', () => {
  it('round-trips through stable JSON', async () => {
    const s = await snapshotOf(BASE_DDL);
    const text = serializeSnapshot(s);
    expect(serializeSnapshot(parseSnapshot(text))).toBe(text);
  });

  it('rejects unknown versions and malformed input', () => {
    expect(() => parseSnapshot('{"formatVersion":2,"engine":"x","tables":[]}')).toThrow(SnapshotFormatError);
    expect(() => parseSnapshot('nope')).toThrow(/not valid JSON/);
    expect(() => parseSnapshot({ formatVersion: 1, engine: 'x', tables: [{ name: 't', columns: [{ name: 'a' }] }] })).toThrow(/columns\[0\]/);
  });
});

describe('redaction', () => {
  it.each([
    ['postgres://admin:s3cr3t@db.internal:5432/app', 'postgres://***:***@db.internal:5432/app'],
    ['mysql://root@localhost/x', 'mysql://***@localhost/x'],
    ['Server=x;User Id=sa;Password=Pa55;', 'Server=x;User Id=sa;Password=***;'],
    ["host=db password='p w' sslmode=require", 'host=db password=*** sslmode=require'],
  ])('%s', (input, out) => {
    expect(redactSecrets(input)).toBe(out);
  });
});

describe('cli', () => {
  it('snapshot then check: exit 0 when clean, 1 on drift, 2 on error', async () => {
    const { file, cleanup } = disposableDb(BASE_DDL);
    cleanups.push(cleanup);
    const schema = join(dirname(file), 'schema.json');
    expect(await main(['snapshot', '--sqlite', file, '--out', schema], io().io)).toBe(0);
    const ok = io();
    expect(await main(['check', '--expected', schema, '--sqlite', file], ok.io)).toBe(0);
    expect(ok.buf.out).toBe('No schema drift detected.\n');

    const other = disposableDb('CREATE TABLE users (id INTEGER PRIMARY KEY);');
    cleanups.push(other.cleanup);
    const bad = io();
    expect(await main(['check', '--expected', schema, '--sqlite', other.file, '--format', 'json'], bad.io)).toBe(1);
    expect(JSON.parse(bad.buf.out).counts.breaking).toBeGreaterThan(0);
    expect(await main(['check', '--expected', schema, '--sqlite', other.file, '--table', 'nothing'], io().io)).toBe(0);

    const err = io();
    expect(await main(['check', '--expected', schema, '--sqlite', 'postgres://u:hunter2@h/db'], err.io)).toBe(2);
    expect(err.buf.err).not.toContain('hunter2');
    expect(await main([], io().io)).toBe(2);
    writeFileSync(schema, '{}');
    expect(await main(['check', '--expected', schema, '--sqlite', file], io().io)).toBe(2);
  });
});
