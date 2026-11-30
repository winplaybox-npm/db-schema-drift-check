export const SNAPSHOT_FORMAT_VERSION = 1;

export interface ColumnSnapshot {
  name: string;
  /** Engine type as declared, normalized to lower case with single spaces. Not mapped across engines. */
  type: string;
  nullable: boolean;
  /** Default expression as text, or null. */
  default: string | null;
  /** 1-based position in the primary key, or 0. */
  primaryKey: number;
}

export interface IndexSnapshot {
  name: string;
  columns: string[];
  unique: boolean;
  partial: boolean;
}

export interface ForeignKeySnapshot {
  columns: string[];
  table: string;
  references: string[];
  onUpdate: string;
  onDelete: string;
}

export interface TableSnapshot {
  name: string;
  columns: ColumnSnapshot[];
  indexes: IndexSnapshot[];
  foreignKeys: ForeignKeySnapshot[];
  /** Metadata the adapter saw but cannot model (e.g. CHECK constraints, triggers, generated columns). */
  unsupported: string[];
}

export interface SchemaSnapshot {
  formatVersion: typeof SNAPSHOT_FORMAT_VERSION;
  engine: string;
  engineVersion?: string;
  tables: TableSnapshot[];
}

export class SnapshotFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotFormatError';
  }
}

export function normalizeType(type: string): string {
  return type.trim().replace(/\s+/g, ' ').toLowerCase();
}

const byName = <T extends { name: string }>(a: T, b: T) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const fkKey = (f: ForeignKeySnapshot) => `${f.columns.join(',')}->${f.table}(${f.references.join(',')})`;

/** Returns a canonical copy: sorted tables/columns/indexes/foreign keys, normalized types. */
export function normalizeSnapshot(s: SchemaSnapshot): SchemaSnapshot {
  return {
    formatVersion: SNAPSHOT_FORMAT_VERSION,
    engine: s.engine,
    ...(s.engineVersion !== undefined ? { engineVersion: s.engineVersion } : {}),
    tables: s.tables
      .map((t) => ({
        name: t.name,
        columns: t.columns.map((c) => ({ name: c.name, type: normalizeType(c.type), nullable: c.nullable, default: c.default, primaryKey: c.primaryKey })).sort(byName),
        indexes: t.indexes.map((i) => ({ name: i.name, columns: [...i.columns], unique: i.unique, partial: i.partial })).sort(byName),
        foreignKeys: t.foreignKeys.map((f) => ({ ...f, columns: [...f.columns], references: [...f.references] })).sort((a, b) => (fkKey(a) < fkKey(b) ? -1 : fkKey(a) > fkKey(b) ? 1 : 0)),
        unsupported: [...t.unsupported].sort(),
      }))
      .sort(byName),
  };
}

/** Stable JSON (sorted, 2-space indented, trailing newline) for committing to a repository. */
export function serializeSnapshot(s: SchemaSnapshot): string {
  return JSON.stringify(normalizeSnapshot(s), null, 2) + '\n';
}

function req(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new SnapshotFormatError(msg);
}
const isStrArr = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** Parse and validate snapshot JSON. Rejects unknown format versions. */
export function parseSnapshot(json: string | unknown): SchemaSnapshot {
  let raw: unknown = json;
  if (typeof json === 'string') {
    try {
      raw = JSON.parse(json);
    } catch {
      throw new SnapshotFormatError('snapshot is not valid JSON');
    }
  }
  const s = raw as Partial<SchemaSnapshot>;
  req(s && typeof s === 'object', 'snapshot must be an object');
  req(s.formatVersion === SNAPSHOT_FORMAT_VERSION, `unsupported snapshot formatVersion ${String(s.formatVersion)} (expected ${SNAPSHOT_FORMAT_VERSION})`);
  req(typeof s.engine === 'string', 'snapshot.engine must be a string');
  req(Array.isArray(s.tables), 'snapshot.tables must be an array');
  s.tables.forEach((t, ti) => {
    const at = `tables[${ti}]`;
    req(t && typeof t.name === 'string', `${at}.name must be a string`);
    req(Array.isArray(t.columns), `${at}.columns must be an array`);
    t.columns.forEach((c, ci) => {
      req(typeof c.name === 'string' && typeof c.type === 'string' && typeof c.nullable === 'boolean', `${at}.columns[${ci}] needs name, type and nullable`);
      req(c.default === null || typeof c.default === 'string', `${at}.columns[${ci}].default must be string or null`);
      req(typeof c.primaryKey === 'number', `${at}.columns[${ci}].primaryKey must be a number`);
    });
    req(Array.isArray(t.indexes) && t.indexes.every((i) => typeof i.name === 'string' && isStrArr(i.columns) && typeof i.unique === 'boolean' && typeof i.partial === 'boolean'), `${at}.indexes is invalid`);
    req(Array.isArray(t.foreignKeys) && t.foreignKeys.every((f) => isStrArr(f.columns) && typeof f.table === 'string' && isStrArr(f.references)), `${at}.foreignKeys is invalid`);
    req(isStrArr(t.unsupported ?? []), `${at}.unsupported must be a string array`);
  });
  return normalizeSnapshot({ ...(s as SchemaSnapshot), tables: s.tables.map((t) => ({ ...t, unsupported: t.unsupported ?? [] })) });
}
