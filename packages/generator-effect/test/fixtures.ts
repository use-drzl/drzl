/**
 * Shared scaffolding for the Effect generator's tests.
 *
 * Every spec here runs the emitted module rather than reading its text, so the helpers below all
 * end at a live import: `emit` returns the module namespace, and the assertions push real values
 * through the schemas it exports. Reading the text proves the generator wrote what the generator
 * meant to write, which is the thing least in doubt.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Analysis, Column, Relation, Table } from '@drzl/analyzer';
import { EffectGenerator } from '../src/index';

/**
 * The effect major this run measures, set per project in `vitest.config.ts`.
 *
 * Every behavioural spec runs once per major. Nothing passes `effectVersion`: the emitted files land
 * where `effect` resolves to the major under test, so the generator's own detection picks it, and a
 * detection that picked wrong would put effect 3 code in front of effect 4 and fail here.
 */
export const EFFECT_MAJOR: 3 | 4 = process.env.DRZL_EFFECT_MAJOR === '4' ? 4 : 3;

const pkgRoot = path.resolve(import.meta.dirname, '..');

/**
 * The directory emitted modules are written under for this run's major.
 *
 * For effect 3 that is `test/` itself, which resolves the package's own `effect`. For effect 4 it is
 * `test/.tmp-effect4`, beside a `node_modules/effect` link to the `effect-4` alias, so both Node's
 * resolver and `tsc` meet effect 4 first. Ignored by the repository's `test/.tmp-*` rule.
 */
export async function scratchRoot(): Promise<string> {
  if (EFFECT_MAJOR === 3) return import.meta.dirname;
  const root = path.join(pkgRoot, 'test', '.tmp-effect4');
  const link = path.join(root, 'node_modules', 'effect');
  const target = path.join(pkgRoot, 'node_modules', 'effect-4');
  await fs.mkdir(path.dirname(link), { recursive: true });
  // Spec files run in parallel workers and each one asks for the link.
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.symlink(target, link, 'dir');
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      if ((await fs.readlink(link)) === target) break;
      if (attempt > 0) throw e;
      await fs.rm(link, { force: true });
    }
  }
  return root;
}

type Decoded = { ok: true; value: unknown } | { ok: false };

/**
 * Decoding through the same copy of effect the emitted module imports. A schema built by one copy
 * and decoded by another would test effect's tolerance of itself rather than the emitted module.
 */
const decode: (schema: unknown, value: unknown) => Decoded = await (async () => {
  if (EFFECT_MAJOR === 4) {
    const S = await import('effect-4/Schema');
    const Exit = await import('effect-4/Exit');
    return (schema: unknown, value: unknown): Decoded => {
      const exit = S.decodeUnknownExit(schema as never)(value);
      return Exit.isSuccess(exit) ? { ok: true, value: exit.value } : { ok: false };
    };
  }
  const S = await import('effect/Schema');
  const Either = await import('effect/Either');
  return (schema: unknown, value: unknown): Decoded => {
    const r = S.decodeUnknownEither(schema as never)(value);
    return Either.isRight(r) ? { ok: true, value: r.right } : { ok: false };
  };
})();

export const col = (name: string, over: Partial<Column> = {}): Column =>
  ({
    name,
    tsType: 'string',
    dbType: 'TEXT',
    nullable: false,
    hasDefault: false,
    isGenerated: false,
    ...over,
  }) as Column;

export const table = (tsName: string, columns: Column[], over: Partial<Table> = {}): Table =>
  ({
    name: tsName,
    tsName,
    columns,
    unique: [],
    indexes: [],
    checks: [],
    ...over,
  }) as never as Table;

export const analysisOf = (tables: Table[], relations: Relation[] = []): Analysis =>
  ({
    dialect: 'postgres',
    tables,
    enums: [],
    relations,
    issues: [],
  }) as never as Analysis;

let seq = 0;

/**
 * A fresh output directory inside this package.
 *
 * Inside, not under `os.tmpdir()`, for two reasons that both bite silently. Node's resolver walks
 * up from the emitted file to find `effect`, and a directory outside the package finds nothing.
 * Prettier resolves its config the same way, so output written elsewhere comes back with double
 * quotes and every assertion about the emitted text fails on punctuation.
 */
async function workDir(): Promise<string> {
  return fs.mkdtemp(path.join(await scratchRoot(), '.tmp-run-'));
}

/**
 * Generate a whole output directory and import one table's module out of it.
 *
 * The file is renamed to a fresh name per call because an ES module is cached by URL: two tests
 * generating different schemas into `t.effect.ts` would both see whichever ran first, and the
 * second one would pass while asserting against the first one's output.
 */
export async function emit(
  analysis: Analysis,
  opts: Record<string, unknown> = {},
  tsName = analysis.tables[0]!.tsName
): Promise<Record<string, unknown>> {
  const dir = await workDir();
  await new EffectGenerator(analysis).generate({ outDir: dir, ...opts } as never);
  const suffix = (opts.fileSuffix as string) ?? '.effect.ts';
  const from = path.join(dir, `${tsName}${suffix}`);
  const to = path.join(dir, `m${process.pid}-${seq++}.ts`);
  await fs.rename(from, to);
  try {
    return (await import(to)) as Record<string, unknown>;
  } finally {
    // Removed once the module is loaded, which it is by here. A generated file left under `test/`
    // is typechecked by this package's tsconfig and linted by the repo config, and one emitted
    // with a `schemaPath` names a schema module that was never written, so a stray directory turns
    // an unrelated `pnpm typecheck` red.
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** One table of one column, imported. The shape most of these tests need. */
export async function emitColumn(
  c: Column,
  checks: Array<{ name?: string; expression: string }> = [],
  opts: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  return emit(analysisOf([table('t', [c], { checks } as never)]), opts);
}

/** The generated text, for the few assertions that really are about what was written. */
export async function emitText(
  analysis: Analysis,
  opts: Record<string, unknown> = {},
  tsName = analysis.tables[0]!.tsName
): Promise<string> {
  const dir = await workDir();
  await new EffectGenerator(analysis).generate({ outDir: dir, ...opts } as never);
  const suffix = (opts.fileSuffix as string) ?? '.effect.ts';
  try {
    return await fs.readFile(path.join(dir, `${tsName}${suffix}`), 'utf8');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** Whether a schema accepts a value, as a boolean, with no Effect vocabulary at the call site. */
export const accepts = (schema: unknown, value: unknown): boolean => decode(schema, value).ok;

/** What a schema returns for a value it accepts, for the tests about defaults. */
export const decoded = (schema: unknown, value: unknown): unknown => {
  const r = decode(schema, value);
  if (!r.ok) throw new Error(`rejected: ${JSON.stringify(value)}`);
  return r.value;
};

export { workDir };

/** A thumbs-up: one code point, two UTF-16 units. The character-count trap in one character. */
export const EMOJI = '\u{1F44D}';
