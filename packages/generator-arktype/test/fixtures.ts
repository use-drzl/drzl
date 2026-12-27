/**
 * The arktype major a run measures, and the copy of arktype the specs and the emitted modules share.
 *
 * Every spec runs once against arktype 2 and once against arktype 3, set per project in
 * `vitest.config.ts`, because the emitted modules are meant to mean the same thing on both. A spec
 * that checks `out instanceof type.errors` has to hold the same copy of arktype the emitted module
 * imported, or every refusal reads as an acceptance, so `type` is exported from here rather than
 * imported from `arktype` in each spec.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';

export const ARKTYPE_MAJOR: 2 | 3 = process.env.DRZL_ARKTYPE_MAJOR === '3' ? 3 : 2;

export const type = (
  ARKTYPE_MAJOR === 3 ? (await import('arktype-3')).type : (await import('arktype')).type
) as typeof import('arktype').type;

const pkgRoot = path.resolve(import.meta.dirname, '..');

/** The exact version of that copy, for the facts that moved inside a major rather than between. */
export const ARKTYPE_VERSION: string = JSON.parse(
  await fs.readFile(
    path.join(
      await fs.realpath(
        path.join(pkgRoot, 'node_modules', ARKTYPE_MAJOR === 3 ? 'arktype-3' : 'arktype')
      ),
      'package.json'
    ),
    'utf8'
  )
).version;

/** Whether this run's arktype is older than `version`, compared numerically part by part. */
export function arktypeBefore(version: string): boolean {
  const a = ARKTYPE_VERSION.split('.').map((n) => Number.parseInt(n, 10));
  const b = version.split('.').map((n) => Number.parseInt(n, 10));
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  return false;
}

/**
 * The directory emitted modules are written under for this run's major.
 *
 * For arktype 2 that is `test/` itself, which resolves the package's own `arktype`. For arktype 3 it
 * is `test/.tmp-arktype3`, beside a `node_modules/arktype` link to the `arktype-3` alias. Ignored by
 * the repository's `test/.tmp-*` rule.
 */
export async function scratchRoot(): Promise<string> {
  if (ARKTYPE_MAJOR === 2) return import.meta.dirname;
  const root = path.join(pkgRoot, 'test', '.tmp-arktype3');
  const link = path.join(root, 'node_modules', 'arktype');
  const target = path.join(pkgRoot, 'node_modules', 'arktype-3');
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
