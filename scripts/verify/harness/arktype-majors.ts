/**
 * Every pool value through every column of every arktype schema, as one JSON document.
 *
 * The arktype counterpart of effect-majors.ts, run once in a tree holding arktype 2 and once in a
 * tree holding arktype 3, with the same tarballs and schemas. The generator writes the same text for
 * both majors and means it to be read the same way, so the two documents have to be identical: the
 * same verdict on every value, and the same value handed back when it is accepted.
 *
 * A column is taken out with `schema.get(key)`, the way the parity pass takes it, so the answer is
 * the field's own and a row-level narrow does not mask it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { type } from 'arktype';
import { POOL } from './pool';

const major = Number.parseInt(
  JSON.parse(readFileSync('node_modules/arktype/package.json', 'utf8')).version,
  10
);

/** A value written down so two runs compare as text, without JSON's NaN and undefined erasure. */
const show = (v: unknown): string => {
  if (v === undefined) return 'undefined';
  if (typeof v === 'bigint') return `${v}n`;
  if (typeof v === 'number') return Object.is(v, -0) ? '-0' : String(v);
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? 'Date(Invalid)' : `Date(${v.toISOString()})`;
  if (v instanceof Uint8Array) return `Uint8Array(${Array.from(v).join(',')})`;
  if (Array.isArray(v)) return `[${v.map(show).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${k}:${show((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
};

const out: Record<string, string> = {};
const gen = path.resolve('src/gen');
for (const dialect of readdirSync(gen).sort()) {
  const dir = path.join(gen, dialect, 'arktype');
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.arktype.ts')).sort();
  } catch {
    continue;
  }
  for (const file of files) {
    const mod: Record<string, unknown> = await import(pathToFileURL(path.join(dir, file)).href);
    for (const name of Object.keys(mod).sort()) {
      if (!/^(Insert|Update|Select)\w+Schema$/.test(name)) continue;
      const schema = mod[name] as { get?: (k: string) => (x: unknown) => unknown; props?: { key: string }[] };
      const keys = (schema.props ?? []).map((p) => p.key).sort();
      for (const key of keys) {
        let field: ((x: unknown) => unknown) | undefined;
        try {
          field = schema.get!(key);
        } catch (e) {
          out[`${dialect}/${file}/${name}/${key}/<field>`] = `threw ${String((e as Error).message).split('\n')[0]}`;
          continue;
        }
        for (const [label, value] of POOL) {
          let answer: string;
          try {
            const r = field(value);
            answer = r instanceof type.errors ? 'reject' : `accept ${show(r)}`;
          } catch (e) {
            answer = `threw ${String((e as Error).message).split('\n')[0]}`;
          }
          out[`${dialect}/${file}/${name}/${key}/${label}`] = answer;
        }
      }
    }
  }
}

process.stdout.write(JSON.stringify({ major, answers: out }));
