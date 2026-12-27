// usage: node effect-majors-compare.mjs <effect-3.json> <effect-4.json>
//
// The two documents effect-majors.ts printed, one per major, compared answer by answer. Every
// answer has to be identical, decoded value included, except the differences named in ALLOWED,
// and each of those has to still differ in exactly the way it says. A ledger entry that stops
// firing fails the run as loudly as a difference nobody named, so a fix reports itself.
import { readFileSync } from 'node:fs';

/**
 * Differences between the effect 3 and effect 4 output that are deliberate.
 *
 * Keyed by the answer's full path, `<dialect>/<file>/<schema>/<column>/<probe>`, and pinning both
 * answers exactly.
 */
const ALLOWED = {
  // A column the analyzer cannot type emits `Schema.Unknown`. effect 3 reads a missing key as
  // `undefined`, which Unknown accepts, so the key was optional in practice even on select; effect
  // 4 checks the key before the value and requires it. A selected row always carries the key, so
  // effect 4 is the right answer. `effect-4-contract.spec.ts` asserts the library half.
  'sqlite/nullable.effect.ts/SelectnullableSchema/s_n_custom/<absent>': {
    v3: 'accept undefined',
    v4: 'reject',
  },
};

const [a, b] = process.argv.slice(2).map((f) => JSON.parse(readFileSync(f, 'utf8')));
if (a.major !== 3 || b.major !== 4) {
  console.error(`FAIL: expected answers from effect 3 and effect 4, got ${a.major} and ${b.major}.`);
  process.exit(1);
}

const keysA = Object.keys(a.answers);
const keysB = Object.keys(b.answers);
const onlyA = keysA.filter((k) => !(k in b.answers));
const onlyB = keysB.filter((k) => !(k in a.answers));
const unnamed = [];
const stale = [];
for (const k of keysA) {
  if (!(k in b.answers)) continue;
  const allowed = ALLOWED[k];
  const differs = a.answers[k] !== b.answers[k];
  if (allowed) {
    if (a.answers[k] !== allowed.v3 || b.answers[k] !== allowed.v4) stale.push(k);
  } else if (differs) {
    unnamed.push(k);
  }
}
for (const k of Object.keys(ALLOWED)) if (!(k in a.answers)) stale.push(k);

let failed = false;
if (onlyA.length || onlyB.length) {
  failed = true;
  console.error('    FAIL: the two majors were not asked the same questions:');
  for (const k of onlyA.slice(0, 10)) console.error(`      effect 3 only: ${k}`);
  for (const k of onlyB.slice(0, 10)) console.error(`      effect 4 only: ${k}`);
  console.error('    The same tarballs and schemas should produce the same schemas and columns.');
}
if (unnamed.length) {
  failed = true;
  console.error(`    FAIL: ${unnamed.length} answer(s) differ between effect 3 and effect 4 output:`);
  for (const k of unnamed.slice(0, 20)) {
    console.error(`      ${k}\n        effect 3: ${a.answers[k]}\n        effect 4: ${b.answers[k]}`);
  }
}
if (stale.length) {
  failed = true;
  console.error('    FAIL: a ledger entry no longer describes the run:');
  for (const k of stale) {
    console.error(`      ${k}\n        effect 3: ${a.answers[k] ?? '(not asked)'}\n        effect 4: ${b.answers[k] ?? '(not asked)'}`);
  }
  console.error('    Delete it if the difference is gone, or re-measure it if it moved.');
}
if (failed) process.exit(1);

const named = Object.keys(ALLOWED).length;
console.log(
  `    ${keysA.length} answers identical across effect 3 and effect 4, bar ${named} named difference(s)`
);
