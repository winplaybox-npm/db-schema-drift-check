import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const BASE_DDL = `
CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL,
  name  varchar(100),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX users_email ON users(email);
CREATE TABLE posts (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  score INTEGER CHECK (score >= 0)
);
CREATE INDEX posts_user ON posts(user_id);
`;

/** Creates a disposable database file; returns its path and a cleanup function. */
export function disposableDb(ddl: string) {
  const dir = mkdtempSync(join(tmpdir(), 'drift-'));
  const file = join(dir, 'db.sqlite');
  const db = new DatabaseSync(file);
  db.exec(ddl);
  db.close();
  return { file, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
