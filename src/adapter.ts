import type { SchemaSnapshot } from './model.js';

/** Database adapters must only introspect: no DDL, DML or migrations. */
export interface IntrospectionAdapter {
  readonly engine: string;
  introspect(options?: { tables?: readonly string[] }): Promise<SchemaSnapshot>;
}
