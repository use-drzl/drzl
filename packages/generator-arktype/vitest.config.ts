import { defineConfig } from 'vitest/config';

/**
 * Every spec runs twice, once against arktype 2 and once against arktype 3, because the emitted
 * modules are meant to accept and refuse the same values on both. `test/fixtures.ts` reads the
 * variable, hands each spec the matching copy of arktype, and puts the emitted modules where
 * `arktype` resolves to it.
 */
export default defineConfig({
  test: {
    projects: [
      { extends: true, test: { name: 'arktype-2' } },
      { extends: true, test: { name: 'arktype-3', env: { DRZL_ARKTYPE_MAJOR: '3' } } },
    ],
  },
});
