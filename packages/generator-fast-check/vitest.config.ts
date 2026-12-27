import { defineConfig } from 'vitest/config';

/**
 * Every spec runs twice, once against fast-check 4 and once against fast-check 5, because the
 * emitted arbitraries are meant to work on both and a user gets whichever their project installs.
 * `test/fixtures.ts` reads the variable and points the emitted modules at the matching copy.
 */
export default defineConfig({
  test: {
    projects: [
      { extends: true, test: { name: 'fast-check-4' } },
      { extends: true, test: { name: 'fast-check-5', env: { DRZL_FAST_CHECK_MAJOR: '5' } } },
    ],
  },
});
