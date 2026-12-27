/**
 * Every pool value through every column of every effect schema, as one JSON document.
 *
 * Run once in a tree holding effect 3 and once in a tree holding effect 4, each with the same
 * tarballs and the same schemas, so the generator writes each major's code from the same analysis.
 * The two documents have to be identical: the effect 4 output exists to accept and refuse exactly
 * what the effect 3 output does, and to hand back the same value when it accepts.
 *
 * A column is taken apart into a one-field struct rather than decoded on its own, because an
 * optional key is a property signature in effect 3 and not a schema, and a one-field struct is the
 * smallest thing both majors decode the same way. A missing key is asked separately, as `<absent>`.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { POOL } from './pool';

const major = Number.parseInt(
  JSON.parse(readFileSync('node_modules/effect/package.json', 'utf8')).version,
  10
);
const Schema: any = await import('effect/Schema');

/** `undefined` for a refusal, the decoded value otherwise. effect 3 and 4 return different shapes. */
const decode: (schema: unknown, input: unknown) => { ok: boolean; value?: unknown } = await (async () => {
  if (major === 4) {
    const Exit: any = await import('effect/Exit');
    return (schema, input) => {
      const exit = Schema.decodeUnknownExit(schema)(input);
      return Exit.isSuccess(exit) ? { ok: true, value: exit.value } : { ok: false };
    };
  }
  const Either: any = await import('effect/Either');
  return (schema, input) => {
    const r = Schema.decodeUnknownEither(schema)(input);
    return Either.isRight(r) ? { ok: true, value: r.right } : { ok: false };
  };
})();

/**
 * A value written down so two runs can be compared as text. `JSON.stringify` turns NaN and both
 * infinities into "null" and drops undefined, which would make two different answers look alike.
 */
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
  const dir = path.join(gen, dialect, 'effect');
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.effect.ts')).sort();
  } catch {
    continue;
  }
  for (const file of files) {
    const mod: Record<string, unknown> = await import(pathToFileURL(path.join(dir, file)).href);
    for (const name of Object.keys(mod).sort()) {
      if (!/^(Insert|Update|Select)\w+Schema$/.test(name)) continue;
      // effect 3 turns a struct with a row-level filter into a refinement with no `fields`, and keeps
      // the struct under `from`; effect 4 keeps `fields` on the checked struct itself.
      let node = mod[name] as { fields?: Record<string, unknown>; from?: unknown } | undefined;
      while (node && !node.fields && node.from) node = node.from as typeof node;
      const fields = node?.fields;
      if (!fields) continue;
      for (const key of Object.keys(fields).sort()) {
        const one = Schema.Struct({ v: fields[key] });
        const record = (label: string, input: unknown) => {
          let answer: string;
          try {
            const r = decode(one, input);
            answer = r.ok ? `accept ${show((r.value as { v?: unknown }).v)}` : 'reject';
          } catch (e) {
            answer = `threw ${String((e as Error).message).split('\n')[0]}`;
          }
          out[`${dialect}/${file}/${name}/${key}/${label}`] = answer;
        };
        for (const [label, value] of POOL) record(label, { v: value });
        record('<absent>', {});
      }
    }
  }
}

process.stdout.write(JSON.stringify({ major, answers: out }));
