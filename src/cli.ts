#!/usr/bin/env node
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { diffSnapshots, formatJson, formatText, severityAtLeast, type Severity } from './diff.js';
import { parseSnapshot, serializeSnapshot } from './model.js';
import { redactSecrets } from './redact.js';
import { openSqliteReadOnly, sqliteAdapter } from './sqlite.js';

const USAGE = `Usage:
  db-schema-drift-check snapshot --sqlite <file> [--out schema.json] [--table t ...]
  db-schema-drift-check check --expected schema.json (--sqlite <file> | --actual other.json)
                              [--format text|json] [--fail-on breaking|potentially-breaking|safe|info] [--table t ...]

Exit codes: 0 no drift at/above --fail-on (default potentially-breaking), 1 drift found, 2 usage or runtime error.
`;

export interface CliIo {
  out(text: string): void;
  err(text: string): void;
}

const stdio: CliIo = { out: (s) => void process.stdout.write(s), err: (s) => void process.stderr.write(s) };

export async function main(argv: string[], io: CliIo = stdio): Promise<number> {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        sqlite: { type: 'string' },
        expected: { type: 'string' },
        actual: { type: 'string' },
        out: { type: 'string' },
        format: { type: 'string', default: 'text' },
        'fail-on': { type: 'string', default: 'potentially-breaking' },
        table: { type: 'string', multiple: true },
        help: { type: 'boolean', short: 'h' },
      },
    });
    const command = positionals[0];
    if (values.help || !command) {
      io.out(USAGE);
      return values.help ? 0 : 2;
    }
    const introspect = async () => {
      if (!values.sqlite) throw new Error('--sqlite <file> is required');
      const db = await openSqliteReadOnly(values.sqlite);
      try {
        return await sqliteAdapter(db).introspect(values.table ? { tables: values.table } : {});
      } finally {
        db.close();
      }
    };
    if (command === 'snapshot') {
      const text = serializeSnapshot(await introspect());
      if (values.out) writeFileSync(values.out, text);
      else io.out(text);
      return 0;
    }
    if (command === 'check') {
      if (!values.expected) throw new Error('--expected <file> is required');
      const failOn = values['fail-on'] as Severity;
      if (!['breaking', 'potentially-breaking', 'safe', 'info'].includes(failOn)) throw new Error('invalid --fail-on');
      if (!['text', 'json'].includes(values.format as string)) throw new Error('invalid --format');
      let expected = parseSnapshot(readFileSync(values.expected, 'utf8'));
      let actual = values.actual ? parseSnapshot(readFileSync(values.actual, 'utf8')) : await introspect();
      if (values.table) {
        const keep = new Set(values.table);
        expected = { ...expected, tables: expected.tables.filter((t) => keep.has(t.name)) };
        actual = { ...actual, tables: actual.tables.filter((t) => keep.has(t.name)) };
      }
      const result = diffSnapshots(expected, actual);
      io.out(values.format === 'json' ? formatJson(result) : formatText(result));
      return result.changes.some((c) => severityAtLeast(c.severity, failOn)) ? 1 : 0;
    }
    io.err(`Unknown command "${command}"\n${USAGE}`);
    return 2;
  } catch (error) {
    io.err(`error: ${redactSecrets(error instanceof Error ? error.message : String(error))}\n`);
    return 2;
  }
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
if (isMain) void main(process.argv.slice(2)).then((code) => (process.exitCode = code));
