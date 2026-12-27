import { configDefaults, defineConfig } from 'vitest/config';

/**
 * Every behavioural spec runs twice, once against effect 3 and once against effect 4, because the
 * generator writes for whichever major the project installs and both have to hold. `test/fixtures.ts`
 * reads the variable and puts the emitted modules where `effect` resolves to that major.
 *
 * The two contract specs assert facts about one major each, so each runs in its own project, and
 * the version-resolution spec, which reads no emitted module, runs once.
 */
export default defineConfig({
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'effect-3',
          exclude: [...configDefaults.exclude, 'test/effect-4-contract.spec.ts'],
        },
      },
      {
        extends: true,
        test: {
          name: 'effect-4',
          env: { DRZL_EFFECT_MAJOR: '4' },
          exclude: [
            ...configDefaults.exclude,
            'test/effect-api-contract.spec.ts',
            'test/effect-version.spec.ts',
          ],
        },
      },
    ],
  },
});
