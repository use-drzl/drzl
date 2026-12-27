/**
 * Which effect major the generator writes for when nobody says.
 *
 * Read from a fake install under a temporary directory, so every case is a manifest this file
 * wrote rather than whatever the workspace happens to have installed. Runs in the `effect-3`
 * project only, since it reads no emitted module.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { resolveEffectVersion } from '../src/index';

const roots: string[] = [];

afterAll(async () => {
  await Promise.all(roots.map((r) => fs.rm(r, { recursive: true, force: true })));
});

/** A project directory whose `node_modules/effect` claims `version`, or none at all. */
async function project(version?: string): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'drzl-effect-version-'));
  roots.push(root);
  if (version) {
    const dir = path.join(root, 'node_modules', 'effect');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'effect', version, exports: { './package.json': './package.json' } })
    );
  }
  return root;
}

const silent = () => {};

describe('resolveEffectVersion', () => {
  it('reads the installed major', async () => {
    expect(resolveEffectVersion(undefined, [await project('3.22.6')], silent)).toBe(3);
    expect(resolveEffectVersion(undefined, [await project('4.2.2')], silent)).toBe(4);
    expect(resolveEffectVersion(undefined, [await project('4.0.0-beta.107')], silent)).toBe(4);
  });

  it('writes for effect 3 when nothing is installed, which is what it always did', async () => {
    expect(resolveEffectVersion(undefined, [await project()], silent)).toBe(3);
  });

  it('lets the option win over the install', async () => {
    expect(resolveEffectVersion(3, [await project('4.2.2')], silent)).toBe(3);
    expect(resolveEffectVersion(4, [await project('3.22.6')], silent)).toBe(4);
  });

  it('tries the anchors in order, the output directory before the working directory', async () => {
    const out = await project('4.2.2');
    const cwd = await project('3.22.6');
    expect(resolveEffectVersion(undefined, [out, cwd], silent)).toBe(4);
    expect(resolveEffectVersion(undefined, [await project(), cwd], silent)).toBe(3);
  });

  it('writes for the nearest known major, and says so, when the installed one is unknown', async () => {
    const warnings: string[] = [];
    const warn = (m: string) => warnings.push(m);
    expect(resolveEffectVersion(undefined, [await project('5.0.0')], warn)).toBe(4);
    expect(resolveEffectVersion(undefined, [await project('2.4.0')], warn)).toBe(3);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain('effect 5.0.0');
    expect(warnings[0]).toContain('effectVersion');
  });
});
