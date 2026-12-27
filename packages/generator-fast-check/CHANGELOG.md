# @drzl/generator-fast-check

## 0.2.2

### Patch Changes

- 76f218e: Import fast-check as a namespace, so the emitted arbitraries work with fast-check 5

  fast-check 5.0.0 has no default export, and every emitted module began with
  `import fc from 'fast-check'`, which failed to compile against it with TS1192. The modules now
  begin with `import * as fc from 'fast-check'`, which works with fast-check 4 and 5, and they call
  nothing else that changed between the two. The package's test suite runs against both majors.

  fast-check 5 also made `fc.assert` and `fc.sample` asynchronous, so a property test written against
  fast-check 4 needs to await them; the docs example now does.

- 76f218e: Draw a CHECK set's members in the type the column's driver returns

  `CHECK (code IN (1, 2))` on a `bigint({ mode: 'string' })` column emitted
  `fc.constantFrom(1, 2)`, which drew numbers for a column whose rows carry the strings `'1'` and
  `'2'`, and the module failed to typecheck against its own row type. On a `bigint({ mode: 'bigint' })`
  column it drew numbers where the driver returns bigints. Members are now spelled for the column's
  wire, `'1'` and `1n` respectively, the way the validation generators already spell them.

  Found by typechecking the fast-check output for the gate's parity matrix, which nothing had done.

- 5a581b4: Refuse a null guard unless every part of the predicate it guards names the guarded column

  `col IS NULL OR P` reduces to `P` because a CHECK passes on NULL and the predicates this parser
  keeps after a guard are NULL when their column is. That covers a part of `P` only if the part names
  `col`. The test checked that `col` was named somewhere in `P`, so a conjunction where one part named
  it and another did not was reduced anyway, and the other part became an unconditional rule on its
  own column:

  ```ts
  // check('hold_context', sql`${t.purpose} IS NULL OR (${t.kind} = 'hold' AND ${t.purpose} IN ('storage', 'settling'))`)
  ```

  restricted `kind` to `'hold'` in every schema, so `{ kind: 'other', purpose: null }` was refused by
  the schema and accepted by Postgres. The same happened with two guards in front of field rules that
  each name only one of them, as in `a IS NULL OR b IS NULL OR (a > 0 AND b > 0)`.

  Each part now has to name every guarded column. Where one does not, the constraint is refused whole,
  as `a IS NULL OR b > 0` already was, and `drzl doctor` reports it. Guards whose every part names the
  column and that hold no null test, including `a IS NULL OR a < b` and
  `a IS NULL OR b IS NULL OR a < b`, still reduce as before. The test errs toward refusing: a part that
  can never be FALSE, such as `length(b) >= 0`, is refused too.

- Updated dependencies [76f218e]
- Updated dependencies [5a581b4]
  - @drzl/validation-core@3.24.0

## 0.2.1

### Patch Changes

- 555524a: Point the README documentation links at a host that resolves.

  Twelve package READMEs linked `https://drzl.dev/generators/<kind>`. That host does not resolve at
  all: curl fails to connect rather than returning a status. The site is published at
  `https://use-drzl.github.io/drzl/`, which every one of the twelve now uses, and each target was
  checked for a 200 before the link was rewritten.

  These are the READMEs npm renders on the package page, so the dead link was the "Full documentation"
  line a reader follows first. A version bump is the only way a corrected README reaches npm, which is
  why a link fix is a release.

  The split was along age: the twelve newest packages used `drzl.dev` and the ten older ones used the
  working form, so the wrong host was copied forward from one new package to the next.

  `@drzl/generator-ts-rest` also carries a version correction. Its source comments, the header it
  writes into every emitted contract, and its test docstring all said `@ts-rest/core` 3.53.0-rc.0 or
  newer, while `package.json` requires `^3.53.0-rc.1`. Both are now rc.1, which is the version the
  package actually pins and tests against. The distinction is real rather than cosmetic: 3.53.0-rc.0
  is published and does carry the Standard Schema support this generator depends on, exporting
  `isStandardSchema`, `validateAgainstStandardSchema` and `parseAsStandardSchema` and no
  `checkZodSchema`. Nothing here has been run against it, so the floor stays at the version the tests
  use and the test file now records why.

## 0.2.0

### Minor Changes

- 617d917: Add `@drzl/generator-fast-check`: fast-check arbitraries generated from a Drizzle schema, one per
  table, bounded by every `CHECK` the analyzer parsed.

  A property test is only as good as the values it draws, and a hand-written arbitrary for a
  constrained column goes wrong twice. The obvious way first: nothing in `fc.integer()` knows the
  column carries `CHECK (quantity BETWEEN 1 AND 999)`, so the test spends most of its runs on rows the
  database would refuse.

  The second is worse, because the code looks right. **Explicit bounds do not exclude NaN.** Measured
  against `fast-check@4.9.0`: `fc.double({ min: 0, max: 100 })` produced 86 NaN in 30,000 samples,
  about one in 350, with nothing outside the range and no infinities. `noNaN: true` removes them. So a
  bounded float column gets a NaN every few hundred runs, the database refuses it, and the failure
  lands in CI on a case that does not reproduce locally.

  Always passing `noNaN: true` would be the obvious correction and is also wrong, because some columns
  really do store NaN. DRZL's analyzer answers this per column, measured against real servers: Postgres
  stores NaN and both infinities in `real` and `double precision`, a `numeric(10,2)` takes NaN and
  refuses either infinity, and `integer`/`bigint` refuse all three. The emitted arbitrary follows the
  column, and both directions are asserted: a column that cannot hold a NaN never gets one, and a
  column that can, still does.

  A row comparison cannot be a per-column arbitrary at all, since neither value alone can be chosen to
  make `price > cost` hold. Both are drawn independently and the pair is ordered by a `.map` over the
  finished record, rather than by `fc.pre` or `.filter`, because a filter shrinks towards values the
  constraint excludes and then discards them: the reported counterexample drifts away from anything the
  database would accept. A `.map` is total, so every shrink step is still a legal row.

  One defect found during the build, and it was flaky rather than reproducible. The first draft
  separated two equal values with `hi + 1`, and `Number.MAX_VALUE + 1 === Number.MAX_VALUE`, so a row
  drawing that value for both sides came out equal and violated the constraint the map exists to keep.
  `fc.double()` reaches that value on an unconstrained column, so it failed on some seeds and not
  others. The emitted helper now scales the step to the magnitude and chooses its direction, because
  lowering overflows at `-Number.MAX_VALUE` and raising overflows at `Number.MAX_VALUE`, both measured.
  It is pinned by tests that drive the emitted helper at both extremes directly, rather than by hoping
  a draw lands there.

  This shares its constraint reading with `@drzl/generator-seed` and deliberately differs in one place:
  an unconstrained column stays unconstrained here. A fixture is there to be looked at, so the seed
  generator narrows an unbounded numeric to a readable window; a property test wants the awkward
  values, so only what the column genuinely cannot hold is excluded.

  `@drzl/cli` gains the `fast-check` kind. Like the `seed` generator it reads nothing from a validation
  generator, so it has no `validation` block and no sibling to derive a path from.
