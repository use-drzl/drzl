// usage: node majors-compare.mjs <library> <older.json> <newer.json>
//
// The two documents a library's *-majors.ts harness printed, one per major, compared answer by
// answer. Every answer has to be identical, decoded value included, except the differences the
// library's ledger names, and each of those has to fire exactly as often as it says, with exactly
// the answers it pins. A ledger entry that stops firing fails the run as loudly as a difference
// nobody named, so a fix reports itself.
import { readFileSync } from 'node:fs';

/**
 * Differences between the older and newer major's answers that are deliberate.
 *
 * Each entry matches answers by mechanism rather than by listing them, pins both answers exactly,
 * and states how many answers it covers, so it can neither quietly widen to a new column nor
 * outlive the difference it was written for.
 */
const LEDGERS = {
  effect: {
    majors: [3, 4],
    entries: [
      {
        // A column the analyzer cannot type emits `Schema.Unknown`. effect 3 reads a missing key as
        // `undefined`, which Unknown accepts, so the key was optional in practice even on select;
        // effect 4 checks the key before the value and requires it. A selected row always carries
        // the key, so effect 4 is the right answer. `effect-4-contract.spec.ts` asserts the library
        // half.
        name: 'an untyped column requires its key',
        match: (k) => k === 'sqlite/nullable.effect.ts/SelectnullableSchema/s_n_custom/<absent>',
        older: 'accept undefined',
        newer: 'reject',
        count: 1,
      },
    ],
  },
  arktype: {
    majors: [2, 3],
    entries: [
      {
        // A JSON column is the flat union `number | object | string | boolean | null`, since the DSL
        // cannot state a recursive JSON value, and its `number` branch takes a top-level Infinity on
        // arktype 2 and refuses it on arktype 3. A JSON column cannot store an infinity, so arktype
        // 3 has the right answer, and zod, valibot and TypeBox already refuse it.
        name: 'a JSON column refuses a top-level Infinity on arktype 3',
        match: (k) =>
          /\/(c_json|c_jsonb|c_jsonb_typed|n_json|m_json|m_n_json|s_blob|s_blob_json|s_text_json|s_n_json)\/Infinity$/.test(
            k
          ),
        older: 'accept Infinity',
        newer: 'reject',
        count: 42,
      },
    ],
  },
};

const [library, olderFile, newerFile] = process.argv.slice(2);
const ledger = LEDGERS[library];
if (!ledger) {
  console.error(`FAIL: no ledger for "${library}". Known: ${Object.keys(LEDGERS).join(', ')}.`);
  process.exit(1);
}
const [a, b] = [olderFile, newerFile].map((f) => JSON.parse(readFileSync(f, 'utf8')));
if (a.major !== ledger.majors[0] || b.major !== ledger.majors[1]) {
  console.error(
    `FAIL: expected ${library} ${ledger.majors.join(' and ')}, got ${a.major} and ${b.major}.`
  );
  process.exit(1);
}

const keysA = Object.keys(a.answers);
const keysB = Object.keys(b.answers);
const onlyA = keysA.filter((k) => !(k in b.answers));
const onlyB = keysB.filter((k) => !(k in a.answers));
const unnamed = [];
const fired = new Map(ledger.entries.map((e) => [e, 0]));
const wrong = [];
for (const k of keysA) {
  if (!(k in b.answers)) continue;
  const entry = ledger.entries.find((e) => e.match(k));
  if (entry) {
    if (a.answers[k] === entry.older && b.answers[k] === entry.newer) fired.set(entry, fired.get(entry) + 1);
    else wrong.push([entry, k]);
  } else if (a.answers[k] !== b.answers[k]) {
    unnamed.push(k);
  }
}

const [older, newer] = ledger.majors.map((m) => `${library} ${m}`);
let failed = false;
if (onlyA.length || onlyB.length) {
  failed = true;
  console.error('    FAIL: the two majors were not asked the same questions:');
  for (const k of onlyA.slice(0, 10)) console.error(`      ${older} only: ${k}`);
  for (const k of onlyB.slice(0, 10)) console.error(`      ${newer} only: ${k}`);
  console.error('    The same tarballs and schemas should produce the same schemas and columns.');
}
if (unnamed.length) {
  failed = true;
  console.error(`    FAIL: ${unnamed.length} answer(s) differ between ${older} and ${newer} output:`);
  for (const k of unnamed.slice(0, 20)) {
    console.error(`      ${k}\n        ${older}: ${a.answers[k]}\n        ${newer}: ${b.answers[k]}`);
  }
}
const stale = ledger.entries.filter((e) => fired.get(e) !== e.count);
if (wrong.length || stale.length) {
  failed = true;
  console.error('    FAIL: a ledger entry no longer describes the run:');
  for (const [e, k] of wrong.slice(0, 10)) {
    console.error(`      "${e.name}" matched ${k}\n        ${older}: ${a.answers[k]}\n        ${newer}: ${b.answers[k]}`);
  }
  for (const e of stale) console.error(`      "${e.name}" fired ${fired.get(e)} time(s), not ${e.count}`);
  console.error('    Delete it if the difference is gone, or re-measure it if it moved.');
}
if (failed) process.exit(1);

const named = ledger.entries.reduce((n, e) => n + e.count, 0);
console.log(
  `    ${keysA.length} ${library} answers identical across ${ledger.majors.join(' and ')}, bar ${named} named in ${ledger.entries.length} ledger entr${ledger.entries.length === 1 ? 'y' : 'ies'}`
);
