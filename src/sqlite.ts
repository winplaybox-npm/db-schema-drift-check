import { SNAPSHOT_FORMAT_VERSION, normalizeSnapshot, normalizeType, type SchemaSnapshot, type TableSnapshot } from './model.js';
import type { IntrospectionAdapter } from './adapter.js';

/** Structural subset of node:sqlite DatabaseSync (or better-sqlite3) used by the adapter. */
export interface SqliteDatabaseLike {
  prepare(sql: string): { all(...params: (string | number)[]): unknown[] };
}

type Row = Record<string, unknown>;

/**
 * SQLite adapter. Only issues SELECT queries and read-only PRAGMAs (table_list, table_xinfo,
 * index_list, index_info, foreign_key_list). Open the database read-only (see openSqliteReadOnly).
 */
export function sqliteAdapter(db: SqliteDatabaseLike): IntrospectionAdapter {
  const all = (sql: string, ...params: (string | number)[]) => db.prepare(sql).all(...params) as Row[];
  return {
    engine: 'sqlite',
    async introspect(options = {}) {
      const version = String((all('SELECT sqlite_version() AS v')[0] ?? {}).v ?? '');
      const master = all("SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY name");
      const tableRows = master.filter((r) => r.type === 'table');
      const wanted = options.tables ? new Set(options.tables) : undefined;
      const tables: TableSnapshot[] = [];
      for (const t of tableRows) {
        const name = String(t.name);
        if (wanted && !wanted.has(name)) continue;
        const createSql = String(t.sql ?? '');
        const unsupported: string[] = [];
        if (/\bcheck\s*\(/i.test(createSql)) unsupported.push('check-constraint');
        if (/\bwithout\s+rowid\b/i.test(createSql)) unsupported.push('without-rowid');
        if (/^\s*create\s+virtual\s+table/i.test(createSql)) unsupported.push('virtual-table');
        for (const m of master) if (m.type === 'trigger' && m.tbl_name === name) unsupported.push(`trigger:${String(m.name)}`);

        const columns = all('SELECT * FROM pragma_table_xinfo(?)', name)
          .filter((c) => {
            if (Number(c.hidden) === 0) return true;
            if (Number(c.hidden) === 2 || Number(c.hidden) === 3) unsupported.push(`generated-column:${String(c.name)}`);
            return false;
          })
          .map((c) => ({
            name: String(c.name),
            type: normalizeType(String(c.type ?? '')),
            nullable: Number(c.notnull) === 0 && Number(c.pk) === 0,
            default: c.dflt_value === null || c.dflt_value === undefined ? null : String(c.dflt_value),
            primaryKey: Number(c.pk),
          }));
        const indexes = all('SELECT * FROM pragma_index_list(?)', name)
          .filter((i) => i.origin !== 'pk')
          .map((i) => ({
            name: String(i.name),
            unique: Number(i.unique) === 1,
            partial: Number(i.partial) === 1,
            columns: all('SELECT * FROM pragma_index_info(?) ORDER BY seqno', String(i.name)).map((c) => (c.name === null ? '<expression>' : String(c.name))),
          }));
        const fkRows = all('SELECT * FROM pragma_foreign_key_list(?) ORDER BY id, seq', name);
        const fkById = new Map<number, Row[]>();
        for (const r of fkRows) fkById.set(Number(r.id), [...(fkById.get(Number(r.id)) ?? []), r]);
        const foreignKeys = [...fkById.values()].map((rows) => ({
          columns: rows.map((r) => String(r.from)),
          table: String(rows[0]?.table),
          references: rows.map((r) => (r.to === null ? '<primary key>' : String(r.to))),
          onUpdate: String(rows[0]?.on_update ?? 'NO ACTION'),
          onDelete: String(rows[0]?.on_delete ?? 'NO ACTION'),
        }));
        tables.push({ name, columns, indexes, foreignKeys, unsupported });
      }
      const snapshot: SchemaSnapshot = { formatVersion: SNAPSHOT_FORMAT_VERSION, engine: 'sqlite', engineVersion: version, tables };
      return normalizeSnapshot(snapshot);
    },
  };
}

/** Opens a SQLite file strictly read-only using node:sqlite (Node >= 22.13). */
export async function openSqliteReadOnly(path: string): Promise<SqliteDatabaseLike & { close(): void }> {
  const { DatabaseSync } = await import('node:sqlite');
  return new DatabaseSync(path, { readOnly: true }) as unknown as SqliteDatabaseLike & { close(): void };
}
