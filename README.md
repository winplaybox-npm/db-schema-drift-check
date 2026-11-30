# db-schema-drift-check

[![CI](https://github.com/winplaybox-npm/db-schema-drift-check/actions/workflows/ci.yml/badge.svg)](https://github.com/winplaybox-npm/db-schema-drift-check/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/db-schema-drift-check.svg)](https://www.npmjs.com/package/db-schema-drift-check)

Read-only schema drift checker. Compare a committed schema snapshot with a target database before deploying, and get a deterministic, classified diff as text or JSON. Ships with a SQLite adapter; zero runtime dependencies.

## Read-only guarantee

The tool never runs migrations, DDL or DML. The SQLite adapter opens databases with `readOnly: true` and only issues `SELECT` queries and read-only PRAGMAs (`table_list`, `table_xinfo`, `index_list`, `index_info`, `foreign_key_list`). Connection strings and credentials are redacted from every error message.

## Supported engines

| Engine | Adapter | Versions | Runtime |
| --- | --- | --- | --- |
| SQLite | `sqliteAdapter` (node:sqlite or better-sqlite3 compatible) | SQLite 3.37+ | Node ≥ 22.13 |
| others | implement `IntrospectionAdapter` | | |

Node's `node:sqlite` is still marked experimental and prints an `ExperimentalWarning`.

## CLI

```sh
# 1. Record the declared schema (e.g. from a freshly migrated database) and commit it
npx db-schema-drift-check snapshot --sqlite ./dev.db --out schema.json

# 2. In CI / before deploy: compare against the target
npx db-schema-drift-check check --expected schema.json --sqlite ./prod-copy.db
npx db-schema-drift-check check --expected schema.json --actual other-snapshot.json --format json --fail-on breaking
```

| Exit code | Meaning |
| --- | --- |
| 0 | no change at or above `--fail-on` (default `potentially-breaking`) |
| 1 | drift found at or above `--fail-on` |
| 2 | usage error, unreadable snapshot or database error |

Text output:

```
BREAKING             column-type            column users.name type differs [expected: varchar(100), actual: text]
POTENTIALLY-BREAKING column-nullability     column users.email allows NULL in the target but is declared NOT NULL [expected: not null, actual: null]
SAFE                 table-unexpected       target has undeclared table audit
```

## API

```ts
import { diffSnapshots, formatText, openSqliteReadOnly, parseSnapshot, sqliteAdapter } from 'db-schema-drift-check';

const expected = parseSnapshot(await readFile('schema.json', 'utf8'));
const db = await openSqliteReadOnly('app.db');
const actual = await sqliteAdapter(db).introspect();
db.close();

const { changes, counts } = diffSnapshots(expected, actual);
console.log(formatText({ changes, counts }));
```

## Classification

`expected` is the declared snapshot, `actual` is the target. Changes are sorted by table, object and kind, so the same inputs always give the same output.

| Change | Severity |
| --- | --- |
| table/column declared but missing, column type differs, primary key differs | breaking |
| nullability differs, unique index missing/changed/unexpected, foreign key missing/unexpected, undeclared NOT NULL column without default | potentially-breaking |
| undeclared table, undeclared nullable or defaulted column, undeclared non-unique index | safe |
| default differs, non-unique index missing/changed, unsupported metadata | info |

## Snapshot format

JSON with `formatVersion: 1`, `engine`, `engineVersion` and `tables[]` (columns, indexes, foreign keys, `unsupported` labels). `serializeSnapshot` writes sorted, stable JSON suitable for code review; `parseSnapshot` validates input and rejects unknown format versions.

## Engine-specific gaps

- Types are compared as declared text (lower-cased); nothing is mapped between engines. SQLite type affinity means `varchar(100)` and `text` behave alike but are reported as different.
- CHECK constraints, triggers, generated columns, `WITHOUT ROWID` and virtual tables are listed as `unsupported` metadata (reported as `info`), not compared in detail.
- Expression indexes show `<expression>` as the column.
- Views are ignored.

## License

MIT
