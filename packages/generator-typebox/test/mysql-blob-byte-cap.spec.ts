/**
 * MySQL's blob family on drizzle 1.0.0-rc.6, which builds it as a buffer column. See the zod
 * generator's spec of the same name for why the byte budget has to hold on a Buffer.
 *
 * Checked through `Value.Check` and through the compiler, which are separate implementations of
 * `maxByteLength`, so a keyword one of them ignored would show as the two disagreeing.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Value } from '@sinclair/typebox/value';
import { TypeCompiler } from '@sinclair/typebox/compiler';
import { SchemaAnalyzer } from '@drzl/analyzer';
import { TypeBoxGenerator } from '../src/index';

const DIR = path.join(__dirname, '.tmp-mysql-blob-byte-cap');

const SCHEMA = `
  import { mysqlTable, blob, tinyblob } from 'drizzle-orm-v1/mysql-core';
  export const t = mysqlTable('t', {
    b: blob('b').notNull(),
    tb: tinyblob('tb').notNull(),
  });
`;

let mod: Record<string, any>;

beforeAll(async () => {
  await fs.rm(DIR, { recursive: true, force: true });
  await fs.mkdir(DIR, { recursive: true });
  const schema = path.join(DIR, 'schema.mjs');
  await fs.writeFile(schema, SCHEMA, 'utf8');
  const analysis = await new SchemaAnalyzer(path.relative(process.cwd(), schema)).analyze({});
  expect(analysis.tables[0], `no table analyzed: ${JSON.stringify(analysis.issues)}`).toBeTruthy();
  await new TypeBoxGenerator(analysis).generate({ outDir: DIR } as never);
  const emitted = path.join(DIR, `t-${process.pid}.ts`);
  await fs.rename(path.join(DIR, 't.typebox.ts'), emitted);
  mod = await import(emitted);
}, 120_000);

afterAll(async () => {
  await fs.rm(DIR, { recursive: true, force: true });
});

const ok = (mode: string, value: unknown) => {
  const schema = mod[`${mode}tSchema`];
  const plain = Value.Check(schema, value);
  expect(TypeCompiler.Compile(schema).Check(value), 'the compiler agrees with Value.Check').toBe(
    plain
  );
  return plain;
};

describe.each(['Insert', 'Update', 'Select'])('%s', (mode) => {
  it('takes a blob and a tinyblob at their byte budgets', () => {
    expect(ok(mode, { b: Buffer.alloc(65535), tb: Buffer.alloc(255) })).toBe(true);
  });

  it('refuses one byte over either budget', () => {
    expect(ok(mode, { b: Buffer.alloc(65536), tb: Buffer.alloc(1) }), 'blob').toBe(false);
    expect(ok(mode, { b: Buffer.alloc(1), tb: Buffer.alloc(256) }), 'tinyblob').toBe(false);
  });

  it('takes a plain Uint8Array, as for every binary column', () => {
    expect(ok(mode, { b: new Uint8Array(10), tb: new Uint8Array(1) })).toBe(true);
  });
});
