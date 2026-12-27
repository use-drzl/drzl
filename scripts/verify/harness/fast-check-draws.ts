/**
 * Every emitted arbitrary, drawn from, under whichever fast-check this tree installed.
 *
 * Compiling says the emitted calls exist. Drawing says fast-check accepts the arguments they pass,
 * which is where a major can break a module that still typechecks: a constraint renamed, a range
 * it now refuses at construction. Each arbitrary is drawn from on its own, so a failure names it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as fc from 'fast-check';

const version = JSON.parse(readFileSync('node_modules/fast-check/package.json', 'utf8')).version;
const gen = path.resolve('src/gen');
let arbitraries = 0;
let draws = 0;
const failures: string[] = [];
for (const dialect of readdirSync(gen).sort()) {
  const dir = path.join(gen, dialect, 'fast-check');
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.ts') && f !== 'index.ts').sort();
  } catch {
    continue;
  }
  for (const file of files) {
    const mod: Record<string, unknown> = await import(pathToFileURL(path.join(dir, file)).href);
    for (const [name, value] of Object.entries(mod)) {
      if (!name.endsWith('Arbitrary') || !value || typeof value !== 'object') continue;
      arbitraries++;
      try {
        const rows = await fc.sample(value as fc.Arbitrary<unknown>, { numRuns: 50 });
        draws += rows.length;
      } catch (e) {
        failures.push(`${dialect}/${file}/${name}: ${String((e as Error).message).split('\n')[0]}`);
      }
    }
  }
}

if (failures.length || arbitraries === 0) {
  console.error(`    FAIL: fast-check ${version} could not draw from every emitted arbitrary:`);
  for (const f of failures) console.error(`      ${f}`);
  if (arbitraries === 0) console.error('      (no arbitrary was found to draw from)');
  process.exit(1);
}
console.log(`    fast-check ${version} drew ${draws} rows from ${arbitraries} emitted arbitraries`);
