import { normalizeSnapshot, type ColumnSnapshot, type ForeignKeySnapshot, type IndexSnapshot, type SchemaSnapshot, type TableSnapshot } from './model.js';

/** breaking: the application will very likely fail. potentially-breaking: may fail or lose integrity. */
export type Severity = 'breaking' | 'potentially-breaking' | 'safe' | 'info';

export type ChangeKind =
  | 'table-missing'
  | 'table-unexpected'
  | 'column-missing'
  | 'column-unexpected'
  | 'column-type'
  | 'column-nullability'
  | 'column-default'
  | 'column-primary-key'
  | 'index-missing'
  | 'index-unexpected'
  | 'index-changed'
  | 'foreign-key-missing'
  | 'foreign-key-unexpected'
  | 'unsupported-metadata';

export interface Change {
  kind: ChangeKind;
  severity: Severity;
  table: string;
  /** Column/index name, foreign-key signature or metadata label. */
  object?: string;
  expected?: string;
  actual?: string;
  message: string;
}

export interface DiffResult {
  /** Stable-sorted by table, object, kind. Empty when the snapshots match. */
  changes: Change[];
  counts: Record<Severity, number>;
}

const SEVERITY_ORDER: Severity[] = ['breaking', 'potentially-breaking', 'safe', 'info'];

export function severityAtLeast(s: Severity, threshold: Severity): boolean {
  return SEVERITY_ORDER.indexOf(s) <= SEVERITY_ORDER.indexOf(threshold);
}

const map = <T extends { name: string }>(xs: T[]) => new Map(xs.map((x) => [x.name, x]));
const fkSig = (f: ForeignKeySnapshot) => `(${f.columns.join(', ')}) -> ${f.table}(${f.references.join(', ')})`;
const fkFull = (f: ForeignKeySnapshot) => `${fkSig(f)} on update ${f.onUpdate.toLowerCase()} on delete ${f.onDelete.toLowerCase()}`;
const idxDesc = (i: IndexSnapshot) => `${i.unique ? 'unique ' : ''}(${i.columns.join(', ')})${i.partial ? ' partial' : ''}`;

function diffColumns(table: string, exp: ColumnSnapshot[], act: ColumnSnapshot[], out: Change[]) {
  const a = map(act);
  const e = map(exp);
  for (const c of exp) {
    const x = a.get(c.name);
    if (!x) {
      out.push({ kind: 'column-missing', severity: 'breaking', table, object: c.name, expected: c.type, message: `column ${table}.${c.name} is declared but missing in the target` });
      continue;
    }
    if (c.type !== x.type) out.push({ kind: 'column-type', severity: 'breaking', table, object: c.name, expected: c.type, actual: x.type, message: `column ${table}.${c.name} type differs` });
    if (c.nullable !== x.nullable) {
      out.push({
        kind: 'column-nullability',
        severity: 'potentially-breaking',
        table,
        object: c.name,
        expected: c.nullable ? 'null' : 'not null',
        actual: x.nullable ? 'null' : 'not null',
        message: x.nullable ? `column ${table}.${c.name} allows NULL in the target but is declared NOT NULL` : `column ${table}.${c.name} is NOT NULL in the target; writes of NULL will fail`,
      });
    }
    if (c.default !== x.default) out.push({ kind: 'column-default', severity: 'info', table, object: c.name, expected: c.default ?? 'none', actual: x.default ?? 'none', message: `column ${table}.${c.name} default differs` });
    if (c.primaryKey !== x.primaryKey) out.push({ kind: 'column-primary-key', severity: 'breaking', table, object: c.name, expected: String(c.primaryKey), actual: String(x.primaryKey), message: `column ${table}.${c.name} primary-key position differs` });
  }
  for (const x of act) {
    if (e.has(x.name)) continue;
    const blocksInserts = !x.nullable && x.default === null && x.primaryKey === 0;
    out.push({
      kind: 'column-unexpected',
      severity: blocksInserts ? 'potentially-breaking' : 'safe',
      table,
      object: x.name,
      actual: x.type,
      message: blocksInserts ? `target has undeclared NOT NULL column ${table}.${x.name} without default; inserts that omit it will fail` : `target has undeclared column ${table}.${x.name}`,
    });
  }
}

function diffIndexes(table: string, exp: IndexSnapshot[], act: IndexSnapshot[], out: Change[]) {
  const a = map(act);
  const e = map(exp);
  for (const i of exp) {
    const x = a.get(i.name);
    if (!x) out.push({ kind: 'index-missing', severity: i.unique ? 'potentially-breaking' : 'info', table, object: i.name, expected: idxDesc(i), message: i.unique ? `unique index ${i.name} is missing; uniqueness is not enforced` : `index ${i.name} is missing (performance only)` });
    else if (idxDesc(i) !== idxDesc(x)) out.push({ kind: 'index-changed', severity: i.unique || x.unique ? 'potentially-breaking' : 'info', table, object: i.name, expected: idxDesc(i), actual: idxDesc(x), message: `index ${i.name} definition differs` });
  }
  for (const x of act) {
    if (!e.has(x.name)) out.push({ kind: 'index-unexpected', severity: x.unique ? 'potentially-breaking' : 'safe', table, object: x.name, actual: idxDesc(x), message: x.unique ? `target has undeclared unique index ${x.name}; writes may be rejected` : `target has undeclared index ${x.name}` });
  }
}

function diffForeignKeys(table: string, exp: ForeignKeySnapshot[], act: ForeignKeySnapshot[], out: Change[]) {
  const a = new Map(act.map((f) => [fkFull(f), f]));
  const e = new Map(exp.map((f) => [fkFull(f), f]));
  for (const [k, f] of e) if (!a.has(k)) out.push({ kind: 'foreign-key-missing', severity: 'potentially-breaking', table, object: fkSig(f), expected: k, message: `foreign key ${fkSig(f)} is missing or differs; referential integrity is not enforced as declared` });
  for (const [k, f] of a) if (!e.has(k)) out.push({ kind: 'foreign-key-unexpected', severity: 'potentially-breaking', table, object: fkSig(f), actual: k, message: `target has undeclared foreign key ${fkSig(f)}` });
}

function diffTable(e: TableSnapshot, a: TableSnapshot, out: Change[]) {
  diffColumns(e.name, e.columns, a.columns, out);
  diffIndexes(e.name, e.indexes, a.indexes, out);
  diffForeignKeys(e.name, e.foreignKeys, a.foreignKeys, out);
  for (const u of a.unsupported) {
    if (!e.unsupported.includes(u)) out.push({ kind: 'unsupported-metadata', severity: 'info', table: e.name, object: u, message: `target has ${u}, which this tool does not compare` });
  }
}

/** Deterministic comparison of a declared snapshot (`expected`) with a target snapshot (`actual`). */
export function diffSnapshots(expected: SchemaSnapshot, actual: SchemaSnapshot): DiffResult {
  const exp = normalizeSnapshot(expected);
  const act = normalizeSnapshot(actual);
  const out: Change[] = [];
  const a = map(act.tables);
  const e = map(exp.tables);
  for (const t of exp.tables) {
    const x = a.get(t.name);
    if (!x) out.push({ kind: 'table-missing', severity: 'breaking', table: t.name, message: `table ${t.name} is declared but missing in the target` });
    else diffTable(t, x, out);
  }
  for (const x of act.tables) if (!e.has(x.name)) out.push({ kind: 'table-unexpected', severity: 'safe', table: x.name, message: `target has undeclared table ${x.name}` });

  const key = (c: Change) => `${c.table}\u0000${c.object ?? ''}\u0000${c.kind}`;
  out.sort((x, y) => (key(x) < key(y) ? -1 : key(x) > key(y) ? 1 : 0));
  const counts: Record<Severity, number> = { breaking: 0, 'potentially-breaking': 0, safe: 0, info: 0 };
  for (const c of out) counts[c.severity]++;
  return { changes: out, counts };
}

export function formatText(result: DiffResult): string {
  if (result.changes.length === 0) return 'No schema drift detected.\n';
  const lines = result.changes.map((c) => {
    const detail = c.expected !== undefined || c.actual !== undefined ? ` [expected: ${c.expected ?? '-'}, actual: ${c.actual ?? '-'}]` : '';
    return `${c.severity.toUpperCase().padEnd(20)} ${c.kind.padEnd(22)} ${c.message}${detail}`;
  });
  const { breaking, 'potentially-breaking': pb, safe, info } = result.counts;
  return `${lines.join('\n')}\n\n${result.changes.length} change(s): ${breaking} breaking, ${pb} potentially-breaking, ${safe} safe, ${info} info\n`;
}

export function formatJson(result: DiffResult): string {
  return JSON.stringify({ formatVersion: 1, counts: result.counts, changes: result.changes }, null, 2) + '\n';
}
