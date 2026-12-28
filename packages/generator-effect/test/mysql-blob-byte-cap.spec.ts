/**
 * MySQL's blob family on drizzle 1.0.0-rc.6, which builds it as a buffer column. See the zod
 * generator's spec of the same name for why the byte budget has to hold on a Buffer. Runs under
 * both effect majors, through the vitest projects.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { SchemaAnalyzer } from '@drzl/analyzer';
import { EffectGenerator } from '../src/index';
import { accepts, scratchRoot } from './fixtures';

const DIR = path.join(await scratchRoot(), '.tmp-mysql-blob-byte-cap');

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
  await new EffectGenerator(analysis).generate({ outDir: DIR } as never);
  const emitted = path.join(DIR, `t-${process.pid}.ts`);
  await fs.rename(path.join(DIR, 't.effect.ts'), emitted);
  mod = await import(emitted);
}, 120_000);

afterAll(async () => {
  await fs.rm(DIR, { recursive: true, force: true });
});

const ok = (mode: string, value: unknown) => accepts(mod[`${mode}tSchema`], value);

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
