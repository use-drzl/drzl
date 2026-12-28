# @drzl/analyzer

## 1.22.1

### Patch Changes

- 55e5c21: Read drizzle-orm 1.0.0-rc.6 schemas correctly. rc.6 stores the text of a `sql` template as a plain string where earlier releases held an array, and the analyzer rendered it as a quoted value, so `age >= 18` came back as `age' >= 18'` and every CHECK constraint was dropped from the generated output. rc.6 also gives SQLite, mssql and Cockroach columns the codec names Postgres and MySQL use, and the `NaN` and infinity answers were keyed on the codec alone: SQLite's `real` refused both infinities, which SQLite stores, and SQLite's and mssql's number-mode `numeric` accepted `NaN`, which SQLite turns into NULL. Those answers are now keyed on the dialect they were measured on. Earlier drizzle releases are unaffected.

## 1.22.0

### Minor Changes

- 331aa82: Read `pgPolicy` in the analyzer, and add `drzl doctor --policies`, which reports the row-level
  security policies each table carries and what they refuse.

  ```bash
  drzl doctor --policies
  ```

  The analyzer read none of this before. A policy names no columns, so it fell through the
  extra-config traversal's column guard and was dropped in silence, and every generated service was
  built from a schema DRZL believed had no security rules at all. `Table` now carries `policies` and
  `rlsEnabled`, including policies attached with `pgPolicy(...).link(table)`, which leave no trace on
  the table they link to and are found as module exports instead.

  **The headline is a table that returns nothing forever.** With row-level security on and no policy
  granting a command, that command does not half-work: the read returns zero rows and the write
  raises `new row violates row-level security policy`. The generated service over it still compiles
  and its return type still promises rows. Measured against Postgres 18.3 through PGlite: on a table
  with RLS enabled and no policies, the owner saw two rows, a plain role saw none, and its insert was
  refused.

  **Three readings this deliberately does not make**, each settled by running it rather than by
  reading the declaration:

  - **A table with policies and no `.enableRLS()` is not unprotected.** `drizzle:EnableRLS` is
    independent of the policies, and declaring any policy makes `drizzle-kit` emit
    `ALTER TABLE ... ENABLE ROW LEVEL SECURITY` on its own. A report keyed on that flag would have
    told people their security rules were inert while Postgres was enforcing them.
  - **A write policy with no `WITH CHECK` refuses writes; it does not wave them through.** A lone
    `FOR INSERT` policy carrying no `WITH CHECK` rejected every insert. This is reported as a door
    that is shut, which is the opposite of what the obvious reading gives.
  - **`FOR UPDATE` and `FOR ALL` with a `USING` and no `WITH CHECK` are not defects.** Both fall back
    to the `USING` expression for the new row: moving a row out of the `USING` set under
    `FOR UPDATE ... USING (owner_id = 1)` raised the same violation, while the identical policy with
    `WITH CHECK (true)` allowed it. Flagging those would be a false positive on the most ordinary
    policy anybody writes.

  A `to` is normalised to role names before it is reported. Drizzle takes a bare string, a `pgRole`
  object or an array mixing the two, and the middle one stringifies to `[object Object]` in the one
  field of a security rule nobody can afford to misread.

  The report ends with the fact no schema change fixes: **no generator emits policy awareness**, so a
  generated read path describes rows the caller may not be allowed to see. That is listed rather than
  counted as a finding, so `--strict` cannot fail a pipeline nobody can make pass.

  `--constraints` and `--policies` are separate reports and passing both is an error rather than a run
  that silently picks one. Non-Postgres dialects carry no `rlsEnabled` at all, rather than `false`,
  so they are absent from the report instead of listed as having row-level security switched off.

  `doctor`'s existing output is unchanged when neither flag is passed.

## 1.21.5

### Patch Changes

- 6aa7581: The transpiled schema is cached in the project, not wherever jiti happened to land

  jiti caches a transpiled schema module in `node_modules/.cache/jiti` **if that directory already
  exists**, and in `{TMP_DIR}/jiti` otherwise, resolved from the jiti instance's base. The base is the
  analyzer module, which sits inside `node_modules/@drzl/analyzer/dist`, so which of the two a run got
  depended on whether the consuming project happened to have a `node_modules/.cache` yet. Measured in
  a project without one: the cache landed in `/tmp/jiti`, so clearing the project cache cleared
  nothing and the following run was warm while reporting itself cold. That is a measurement hazard
  before it is anything else, and it cost an earlier profiling session an hour of warm runs believed
  to be cold.

  It is now `node_modules/.cache/jiti` under the working directory, always, and only when the project
  has a `node_modules` to put it in: a project without one is not handed a directory tree it did not
  ask for, and jiti's own default takes over.

  The cost being cached is worth knowing, since the cache is content-keyed and a saved schema is
  therefore always a cold transpile. Measured on a 53 KB schema of 30 tables, in one long-lived
  process, which is what `drzl watch` is:

  ```
  first analysis                    70ms
  again, file unchanged             10ms
  after a save                     254ms
  again, unchanged since that save   9ms
  reverted to earlier content      134ms
  ```

  The last row is the disk cache working: content seen before costs about half of content seen for the
  first time, which is what makes its location worth pinning down. The third row answers whether
  `watch` could hold a warm jiti instance across rebuilds and skip the cost. It could not. The cache
  key is the content, the content is what changed, and transpiling it is what seeing the edit means.

## 1.21.4

### Patch Changes

- 8903870: `CHECK (LENGTH(col) <= n)` on MySQL is a byte budget, and is now read as one

  The CHECK parser is one parser for every engine, and `length()` is not one function:

  ```
              length()      char_length()   octet_length()
  Postgres    characters    characters      bytes
  SQLite      characters    characters      bytes
  MySQL       BYTES         characters      bytes
  ```

  So `CHECK (LENGTH(name) <= 5)` on a MySQL `varchar` was read as a five-character cap where the
  server enforces five bytes. Measured on 8.4.11 on utf8mb4 through a real constraint: `'一'` is
  accepted at three bytes and `'一二'` is refused at six bytes and two characters, while the schema
  accepted the second. The error ran in the safe direction, since five bytes can never be more than
  five characters, so no valid row was ever turned away; it under-enforced, which is the half a
  validator exists for.

  Verified end to end after the fix, the emitted schema against the server that enforces the CHECK:
  six values covering ASCII, CJK and emoji, at and over the bound, and the two agree on every row.

  `Table` now carries the engine it was declared for. That is the same kind of duplication `Column`
  already has, where `maxBytes`, `allowsNaN` and `format` are dialect-derived facts stamped on so
  nothing downstream has to know which server it is looking at; the shared check helpers take a
  `Table` rather than an `Analysis`, and `length()` is the one thing they could not read without it.
  `parseCheck` takes the dialect as an optional third argument, and absent still means the Postgres
  reading, so a caller that does not know its engine keeps the answer it already had.

  `LengthCheck` also carries the function as written. The label the constraint ledger matches an
  issue's message against is built from it, and deriving the name back from the unit would have
  relabelled a user's `length(name) <= 5` as `octet_length(name) <= 5`: a constraint they did not
  write, in the one string two surfaces compare exactly. `char_length` is still printed as `length`,
  which Postgres treats as the same function.

  SingleStore is MySQL wire-compatible and is deliberately not claimed, for the reason the analyzer
  gives everywhere else: no server of its own was measured.

## 1.21.3

### Patch Changes

- 866dbaa: Correct what `allowsNaN` says about MySQL, which was true of the wrong client path

  The doc comment on `Column.allowsNaN` said a MySQL `decimal` "refuses them outright rather than
  storing `0.00`". That is the text path's answer, through the `mysql` CLI. It is not what happens on
  the binary prepared path `mysql2`'s `execute()` uses, which is the one drizzle takes and the one a
  validator sits in front of. Measured on 8.4.11 in `STRICT_TRANS_TABLES`:

  ```
  float, double     all three refused, "Out of range value"
  decimal(10,2)     all three stored as 0.00, silently, SHOW WARNINGS empty
  int               NaN stored as 0 silently; both infinities refused
  bigint            NaN stored as the int64 minimum silently; both infinities refused
  ```

  A control rules out ordinary overflow: a finite `1e308` into the same `decimal(10,2)` is refused.

  The comment ships in the published type declarations, so this is a change to the artifact rather
  than a repository-only edit. No behaviour changes: the flag was already `false` on every MySQL
  numeric and the test suite already pinned the decimal case, both correctly. What the comment now
  also states is why `false` is right even though the server takes the row: it is not accepting the
  value, it is storing a different one, and a validator whose job is to say what the database will do
  with a write cannot call that acceptance.

## 1.21.2

### Patch Changes

- b37c158: A temporal column carried as text no longer accepts a blank string

  `date({ mode: 'string' })`, `timestamp({ mode: 'string' })`, `time()` and `interval()` were typed
  `string` and stated nothing else, so every generator emitted a bare string and the schema accepted
  `''`. Postgres refuses `''` for every one of those types, so the schema admitted a write the
  database will not take. `''` is what an untouched form control submits, which is how it reaches an
  insert.

  The check is a floor, not a shape, and deliberately so. A date-shaped pattern turns away rows the
  server stores: Postgres reads `'today'`, `'January 8, 1999'`, `'01/08/1999'` and `'20200101'` as
  dates, which is why `format` has never carried a date entry. What survives is `\S`, unanchored, so
  it means "holds at least one non-whitespace character". Measured through PGlite, every Postgres
  temporal type refuses `''` and `' '` and accepts a valid value with surrounding whitespace, so this
  refuses exactly the set the server refuses and nothing else.

  Which columns carry it is decided per engine and per type, because the servers do not agree:

  - **Postgres** marks `date`, `time`, `timetz`, `timestamp`, `timestamptz` and `interval`.
  - **MySQL** marks `date`, `datetime` and `timestamp`, and deliberately **not** `time`. Measured on
    8.4.11 in `STRICT_TRANS_TABLES`, a `time` column accepts `''` and stores `00:00:00`, silently,
    with `SHOW WARNINGS` empty. Refusing there would be stricter than the server.
  - **SQLite** marks nothing, since it stores whatever text it is given, and SingleStore, mssql and
    Cockroach are unmarked because no server of theirs was measured.

  The marker is set on both drizzle majors, through the codec on 1.x and the class name on 0.4x, and
  a test asserts the two describe every column in the grid identically. Every generator picks it up
  through the existing format mechanism, so zod, valibot, ArkType, TypeBox, Effect and JSON Schema all
  state it without a change of their own.

  The date modes of the same columns are untouched: those are a `Date`, not a string.

## 1.21.1

### Patch Changes

- acef357: Fix a dead link that shipped in every one of these READMEs. They pointed at
  `docs/sponsor.md`, and only `dist` is listed in `files`, so on npm that path resolves to nothing.
  They now point at https://use-drzl.github.io/drzl/sponsor, which answers 200. npm publishes README
  regardless of `files`, which is what makes this a change to the published artifact rather than a
  repository-only edit.

  The CLI README additionally listed four of its eight commands, omitting `doctor` and `explain`
  despite both having their own documentation pages, and did not say that all fourteen generators
  arrive with the CLI so no separate install is needed.

## 1.21.0

### Minor Changes

- 2c8b20b: drizzle-kit interop: the schema path can come from drizzle.config.ts, so it is written once

  A drizzle-kit project already names its schema in `drizzle.config.ts`, and DRZL demanded the
  same path again in `drzl.config.ts`; two files stating one fact is how the copies drift. Now
  `schema` is optional: when omitted, DRZL reads kit's config instead, trying
  `drizzle.config.ts`, `.js`, `.json` in kit's own candidate order (measured on drizzle-kit
  0.31.10), announcing the file it read, and honouring kit's whole `schema` surface: a string, an
  array, glob patterns, and a directory expanded one level exactly as kit expands it. The new
  `drizzleKit` key pins it down when wanted: a path mirrors kit's `--config` flag, `true` makes a
  missing kit config an error, `false` disables the fallback. `schema` always wins when both are
  set, with a warning; neither yielding a schema is an error naming both files. The `dialect` the
  kit config declares is cross-checked against what the analyzer measures and a contradiction
  warns, since a stale dialect line usually means the config points somewhere it should not.
  `watch` treats it all as config surface: the resolved directories are watched (glob bases
  included, so a new file matching the pattern rebuilds), and editing `drizzle.config.ts`
  re-resolves the schema. `SchemaAnalyzer` now takes `string | string[]` so a barrel-less
  multi-file schema analyzes as one schema; duplicate export names are judged by what Drizzle
  says they are (table name, SQL schema, columns), so the ordinary re-export pattern stays
  silent and a genuine disagreement warns as `DRZL_ANL_DUP_EXPORT`, keeping the first file's
  export deterministically.

### Patch Changes

- cf19c30: Unsigned integer columns get the range they actually hold

  `int('x', { unsigned: true })` emitted the signed range, `gte(-2147483648).lte(2147483647)`,
  so the select schema refused every stored value in [2^31, 2^32-1] on a column shape MySQL
  users reach for constantly. The whole family had the same defect, differently per major. On
  drizzle-orm 0.4x the flag lives only in `config.unsigned` and no range table read it, so every
  width kept its signed bounds and `serial`, unsigned by its own definition, had no bounds at
  all: an auto-increment column accepted -1. On drizzle v1 the `uint16`/`uint24`/`uint32`
  semantics had no arm and fell to the implicit-decimal path, `integer: false` with
  +/-9999999999, and `uint64` fell back to the class table's signed int64 range, so
  `bigint({ mode: 'bigint', unsigned: true })` refused 18446744073709551615n, a value the driver
  really returns.

  The analyzer now answers every unsigned width on both majors with the type's own range:
  tinyint [0, 255], smallint [0, 65535], mediumint [0, 16777215], int [0, 4294967295], bigint in
  number mode [0, 9007199254740991], the safe-integer ceiling the number wire imposes, and
  bigint in bigint mode [0, 18446744073709551615], representable because the value is a bigint,
  which is how 18446744073709551615n lands in emitted literals. `serial` takes the number-mode
  answer with a BIGINT label on both majors. `bigint({ mode: 'string', unsigned: true })` stays
  the string the driver returns: v1 spells it `string uint64` and the string-mode arm keyed on
  `int64` alone. SingleStore ships the same builders and takes the same table, which also closes
  a signed gap: its tinyint and mediumint carried no range on 0.4x while v1 stated `int8` and
  `int24` for the same columns. Postgres and SQLite have no unsigned spelling and are untouched,
  asserted by test.

  Measured against a live MySQL 8.4.11 in STRICT_TRANS_TABLES: every ceiling stores and comes
  back, value for value, through mysql2 under both majors, and -1 and each ceiling plus one are
  refused with ER_WARN_DATA_OUT_OF_RANGE. A CHECK on an unsigned column still folds into the
  bound in its wire's spelling: `.gte(10).lte(4294967295)` on the number wire, `.gte(10n)` on
  the bigint wire. Official drizzle-zod, drizzle-valibot, drizzle-arktype and drizzle-typebox
  answer the same probes identically on both majors, so the fixed schemas agree with first-party
  behavior on every unsigned width, including the safe-integer ceiling for number mode and for
  serial. The JSON Schema generator also narrows its bigint pattern on unsigned columns, from
  `^-?\d+$` to `^\d+$`: the sign is the one half of the range a pattern can state exactly.

- c56125f: Bound a `bigint({ mode: 'string' })` column by the input syntax its own server parses, per dialect

  The arm that typed this column a string (addendum BK) stated nothing else, so every generator
  emitted a bare string. Graded against a real Postgres through PGlite with the parity gate's own
  36-value probe pool, that schema disagreed with the server on **14** of them, and on every one
  of the 14 `drizzle-orm`'s own validator agreed with the server: `''`, `'hello'`, a 300-character
  run, three and five emoji, `'12.5'`, a uuid, `'not-a-uuid'`, `'happy'`, `'zzz'`, `'2020-01-01'`,
  `'12:00:00'`, `'10.0.0.1'` and `'999.999.999.999'` all validated and then failed at the INSERT,
  which is the outcome an insert schema exists to prevent.

  The column now carries a `format`, which is the vehicle all six validation generators already
  route through `COLUMN_FORMATS`, so nothing in any generator changed. There are **two** patterns,
  because the two servers disagree in both directions, measured on PGlite and on a live MySQL
  8.4.11: Postgres stores `'0x1f'` as 31 and `'1_000'` as 1000 and refuses `'12.5'`, while MySQL
  refuses the first two as "Data truncated" and stores `'12.5'` as 13, rounded. A single pattern
  would have to be their union, which readmits `'12.5'` on Postgres and leaves the defect standing,
  or their intersection, which turns away rows each server really stores. So Postgres gets an
  integer-literal grammar (sign, surrounding whitespace, underscore separators, decimal or
  `0x`/`0o`/`0b`, leading zeros, and the `_` Postgres allows directly after a base prefix) and
  MySQL gets a decimal-number grammar with an optional fraction and exponent. SingleStore takes
  MySQL's, as every other MySQL-shaped answer in the analyzer does; SQL Server takes neither,
  because no SQL Server was measured for its conversion rules, and Cockroach never reaches the arm
  at all.

  Verified against the servers rather than reasoned about. Postgres: 16160 probes, boundary sweeps
  in all four bases and random shapes, **zero** values the server takes and the pattern refuses.
  MySQL: 3319 probes against each of a signed and an unsigned column, **zero** again. The read path
  is covered too, since the `bigint:string` codec casts to text and registers no normalize, so a row
  written `'0x1f'` reads back `'31'`: every value either server hands back validates.

  Neither pattern states the magnitude, and that is deliberate. On MySQL it is not expressible: the
  range applies to the **rounded** value, so `'9223372036854775807.4'` is a row and
  `'9223372036854775807.6'` is not, and `'92233720368547758070e-1'` is the int64 maximum. On
  Postgres it is expressible, and the exact ladder was built and agreed with the server 16160/16160,
  but leading zeros and separators make it a per-digit ladder of about 1200 characters, and the
  ArkType generator states a format as a regex literal inside the type expression: the emitted
  module then fails to compile with TS2589, measured on the real emitted output, where the 101
  character pattern that ships compiles clean. Emitting a module that does not typecheck is a worse
  failure than the bound it buys, and every value the pattern admits that Postgres refuses is
  exactly an out-of-range magnitude, so the syntax half is complete on its own. The tests assert
  that remainder in both directions, so stating it later reports itself.

  The unsigned spelling shares the MySQL pattern, and that is what makes it agree with the database:
  `drizzle-orm` at 1.0.0-rc.4 caps `bigint({ mode: 'string', unsigned: true })` at the signed int64
  maximum and so refuses `'18446744073709551615'`, which MySQL 8.4.11 stores in a `bigint unsigned`
  and hands straight back. DRZL accepts it.

  Every other column shape is untouched, proved rather than asserted: master's dists and this
  branch's were run side by side over the parity gate's three fixtures, and all 90 emitted files are
  byte identical. With a mode-string bigint column added to the Postgres and MySQL fixtures, 78 of
  90 stay identical and the 12 that differ are exactly the two `matrix` modules in each of the six
  generators, each diverging first at the new column's own line.

- 02fc84a: The valibot and ArkType generators refuse `Infinity` and `-Infinity` on a MySQL or SingleStore
  `float`, `double` and `real`, which the server refuses too.

  An infinity is a value the schema has to answer for per dialect rather than once, and until now the
  analyzer only ever said yes. Postgres genuinely stores both in a `real` and a `double precision` and
  hands them back on SELECT, so all four generators accept them there and that does not change. A real
  MySQL 8.4.11 in `STRICT_TRANS_TABLES` stores neither, in any of the three columns: measured on the
  binary prepared path, which is the one that puts the real IEEE double on the wire, `float`, `double`
  and `real` all answer `ER_WARN_DATA_OUT_OF_RANGE` for `Infinity`, `-Infinity` and `NaN` alike, while
  `double` and `real` take 1e300 and 3.4028235e38 unchanged. The column carried no flag at all for
  that, and an absent flag reads the same as an unmeasured one.

  **The mechanism is the magnitude bound, doing this by accident.** Measured on the installed
  libraries: `z.number()` and `Type.Number()` refuse a non-finite number with no bound at all, so zod
  and TypeBox were never affected. `v.number()` and ArkType's `number` take both infinities, and only
  a range holds them back, one end each, so `v.maxValue(n)` refuses `+Infinity` whatever `n` is and
  `number >= 0` still accepts it. MySQL's `float` carries the float32 range and was therefore already
  right; its `double` and `real` carry no finite bound, because every finite JS number fits in an
  8 byte float and no finite bound on one is truthful, and those are what leaked. Unlike the `NaN`
  leak this repeats, no union arm was needed: a bare `number` takes an infinity wherever it stands, so
  the two libraries leaked in `select`, `insert` and `update`, on the object and through a field
  pulled out of the schema.

  **What changes.** `@drzl/analyzer` now states the refusal outright, as `allowsNaN: false` and
  `allowsInfinity: false` on the MySQL and SingleStore `float`, `double` and `real` columns, on both
  the drizzle 0.4x class-name path and the v1 codec path. That is a third state rather than the
  absence of the first, and `@drzl/validation-core` gains `nonFiniteRefused` to read it: `true` is
  stored and returned, `false` is offered and refused, absent is unstated. The valibot generator emits
  `v.check((val) => Number.isFinite(val), 'a finite number')` and the ArkType generator a `.narrow`
  with the same predicate, in both cases only where no bound already refuses both ends. On ArkType
  that replaces the narrower `NaN` narrow on the same columns rather than joining it, since
  `Number.isFinite` is false for `NaN` too.

  **Postgres does not move, and neither does SQLite.** A Postgres `real` and `double precision` still
  accept `NaN` and both infinities in every mode, nullable or not. SQLite is deliberately untouched
  and is a third answer rather than MySQL's: a real SQLite 3.53.4 stores both infinities in a `real`
  and hands them back, and silently turns `NaN` into NULL, so its column still states neither flag and
  its emitted output is unchanged. MySQL's `decimal` is untouched for a similar reason: on the same
  prepared path the server silently stored `0.00` for all three where the text path answers `Incorrect
decimal value`, and "refuses" is only half true of a column that accepted the row.

  The zod, TypeBox, Effect and JSON Schema generators do not change. The first two already refused
  both infinities everywhere, Effect builds on `Schema.Finite` unconditionally, and JSON has neither
  value to express. Generated output is byte identical everywhere else: master's analyzer and
  generators run beside these over the same schemas produced 80 emitted file pairs, of which the 8
  that differ are exactly valibot and ArkType on MySQL and SingleStore, on both drizzle majors.

## 1.20.1

### Patch Changes

- 0e295da: Type a v1 `bigint({ mode: 'string' })` column as the string the driver returns, so its generated
  select schemas stop rejecting every row

  Drizzle 1.0.0-rc.4 stamps `dataType: 'string int64'` on the string mode, with codec
  `bigint:string` on pg and mysql and no codec at all on singlestore and mssql, measured off real
  columns (`PgBigIntString`, `MySqlBigIntString`, `SingleStoreBigIntString`, `MsSqlBigInt`). The
  int64 arm keyed tsType on `js === 'bigint'` alone, so this shape came back `number`, and every
  generator keys on tsType, so every emitted select schema refused every value the column returns
  and every insert schema refused the string the driver wants.

  The driver side was measured rather than assumed: the `bigint:string` codec casts the column to
  text on the wire and registers no normalize, where `bigint` normalizes with `BigInt` and
  `bigint:number` with `Number`, and a live read through PGlite on the same rc hands back `'123'`
  and `'9223372036854775807'` as JS strings. `drizzle-orm/zod` at the same rc agrees, accepting
  '123' and refusing both `123` and `123n`.

  The shape carries no numeric facts, mirroring `string numeric`: `isIntegerColumn` reads "min and
  max both present" as an integer column, and the generators' string arms state none. Bounding the
  string by digits pattern and int64 range, as the official generator does, is a recorded follow-up.

  v1-only: drizzle-orm 0.45.2 spells `PgBigIntConfig<'number' | 'bigint'>` and branches only on
  `mode === "number"`, so 0.4x has no string mode, and a type-invalid `mode: 'string'` there
  silently builds the `PgBigInt64` bigint mode, which really does return a bigint and keeps its
  class-map answer.

## 1.20.0

### Minor Changes

- a0e49e3: Multi-schema support: two tables of the same name in different Postgres schemas, addressed and
  generated end to end.

  `pgSchema('reporting').table('users', ...)` and `pgTable('users', ...)` are two different relations
  that share one database name. The analyzer already recorded which schema each was declared in, and
  nothing downstream read it, so every surface that addresses a table by name treated the two as one.

  What was measured, rather than assumed, before any of this was written:

  - **File names, export names, the barrel, the service and router files never collided.** All of them
    are derived from the Drizzle _export_ name, which is unique within a module by construction, so
    `users.zod.ts` and `reportingUsers.zod.ts` sat side by side and the barrel was already valid. That
    is now pinned by a test rather than left to hold by accident.
  - **The OpenAPI document refused to build at all.** Both tables wanted `/users`, and the path guard
    threw rather than let one silently overwrite the other. It was right to.
  - **The config filters over-matched in silence.** `exclude: ['users']` took both, and
    `columns: { users: { ... } }` narrowed both.
  - **Foreign keys could not say which schema they pointed into.** A key to `reporting.users` and a
    key to `public.users` both recorded `foreignTable: 'users'`, so anything resolving one back to a
    table object got whichever it happened to see first.

  ### Addressing one schema from a config

  `include`, `exclude` and the `columns` keys now match a schema-qualified name as well as the bare
  one:

  ```ts
  export default defineConfig({
    schema: 'src/db/schema.ts',
    exclude: ['reporting.*'],
    columns: {
      'public.users': { omit: ['passwordHash'] },
    },
    generators: [{ kind: 'zod' }, { kind: 'json-schema', document: true }],
  });
  ```

  - **A bare pattern still matches in every schema.** `exclude: ['users']` written before a
    `reporting` schema existed means "the users tables", and narrowing it to one of them would start
    generating an endpoint the config had already turned off. When a bare pattern really does reach
    two schemas, DRZL now says so and names the qualified spellings. A warning and not an error,
    because it has to keep parsing a config that works, and because the direction `exclude` takes is
    the safe one anyway. It matters most for `columns`, where a column pattern only has to match in
    one of the tables its entry matched: `columns: { users: { pick: ['id', 'email'] } }` narrows both
    tables and the one with no `email` silently keeps only `id`, with no typo for the existing check
    to report.
  - **`public.` is the spelling for the default schema.** Not an arbitrary choice: Drizzle refuses
    `pgSchema('public')` outright, so a plain `pgTable` is the only way to declare a table there and
    an absent schema _is_ `public`. `public.users` therefore names exactly one table, and no analysis
    can ever contradict it by carrying `schema: 'public'`.
  - **`*` works on either side of the dot**, so `reporting.*` is a schema and `*.users` is every
    `users`.

  ### What else follows the schema now
  - `Table.schema` is documented as the fact everything reads, and `qualifiedTableName` is exported
    so one function decides what a qualified name looks like.
  - `ForeignKey.foreignSchema` and `Column.references.schema` are new, so a key states which schema it
    points into. `Relation.from`, `.to` and `.via` are qualified names, and the nested-schema planner
    and the oRPC relation procedures resolve them qualified. On a schema that calls no `pgSchema` a
    qualified name is the bare name, so every one of these is byte for byte what it was.
  - The OpenAPI document gives a schema-qualified table its own path, `/reporting/users`, and its own
    tag. A table in the default schema keeps the bare `/users`. The duplicate-path guard stays: it
    still catches two exports of one table name in one schema, which Drizzle allows.
  - The `.meta()` facts carry `schema` beside `table`, added rather than folded in, so existing
    emitted metadata is unchanged and a consumer can still tell `reporting.users` from `public.users`.

  ### Fixed along the way

  Relations declared with `defineRelations` named their target by its **key in the schema object**
  rather than by its table name, while the other end of the same relation was a table name. Every
  consumer resolves those strings against `Table.name`, so for any export whose name differs from its
  table's, `export const reportingUsers = reporting.table('users', ...)` being the obvious case, the
  relation was dropped in silence and no nested schema or relation procedure was emitted for it. Both
  ends are now read off the table object Drizzle already provides.

  Verified end to end: a project generated from a schema holding `public.users`, `reporting.users` and
  a child in each is compiled with `tsc --strict` under `nodenext`, with a probe that imports both
  `users` schemas through the barrel at once and reads a field only one of them has.

## 1.19.0

### Minor Changes

- 7a46b64: Emitted zod schemas can now carry the facts they cannot state about themselves.

  `{ kind: 'zod', path: 'src/validators/zod', meta: true }` attaches zod's own `.meta()` to every
  field and every table schema: the declared SQL type, the primary key, the unique constraints, the
  dialect, whether the database generates or defaults the value, the declared width, and the CHECK
  constraints, including the ones DRZL does not enforce.

  ```ts
  bio: z.string().nullable().meta({ sqlType: 'text' }),
  ```

  ```ts
  SelectusersSchema.shape.bio.meta(); // { sqlType: 'text' }
  SelectusersSchema.meta().primaryKey; // ['id']
  ```

  `z.toJSONSchema` copies the keys through, so the same option is what gets a declared width into an
  OpenAPI document: DRZL enforces `varchar(254)` as a `.refine()`, and `toJSONSchema` drops every
  refinement **in silence**, so without this the document says the column is an unbounded string and
  nothing in it says otherwise. `maxLength` is the JSON Schema keyword, so a validator acts on it.

  Off by default. On a ten-column table it costs about 48 bytes per field and 156 per schema, and
  roughly doubles the emitted module; generated code ships in your bundle.

  **Where it attaches is the whole design problem, and it is measured rather than reasoned about.**
  `.meta()` returns a clone carrying the entry, so an operation that clones keeps it and one that
  wraps does not. On zod 4.4.3, `.refine()`, `.min()`, `.describe()` and `.brand()` all preserve it,
  while `.nullable()`, `.optional()`, `.default()`, `z.array()` and `.pipe()` each build a new schema
  whose own `.meta()` answers `undefined`, reachable only at `.def.innerType`. DRZL wraps every
  nullable column, every array, every optional-on-insert column and every field of an update schema,
  so attaching to the base type would lose the metadata for most of the output. It is therefore
  attached last, after every wrapper, which is also the position `z.toJSONSchema` reads as the
  property's own keywords rather than as one arm of its `anyOf`.

  Every key had to say something the schema does not already say. `nullable` is deliberately absent
  for that reason: `.nullable()` is in the chain and `anyOf: [..., { "type": "null" }]` is in the
  JSON Schema, so it would be a second copy of an answer the consumer already has. `hasDefault` is
  present because a defaulted column and a nullable one are both `.optional()` on insert and the
  wrapper cannot tell them apart. `unenforcedChecks` is present because nothing else in the emitted
  module mentions a CHECK that DRZL declined; `drzl doctor` was the only place it appeared.

  `{ meta: { description: true } }` additionally writes a `description`, which `toJSONSchema` maps to
  the JSON Schema keyword of that name and which is the only key here any OpenAPI viewer renders
  without being taught. It is separate because it is prose repeating the machine-readable keys beside
  it, and prose is the most expensive thing in the output.

  **There are no column comments to carry, and this was measured before the feature was scoped.**
  `drizzle-orm` exposes none at all on either major: no comment-ish own key or prototype method on a
  built column, and `pg.text('a', { comment: 'hello' })` is refused by TypeScript as an excess
  property and, when passed through a variable, dropped at runtime with the string unreachable from
  the built column by any path. Every key above is therefore a fact the analyzer derived, never text
  the user wrote. The zod generator's documentation states this outright, because expecting it to
  work is reasonable.

  zod only, deliberately. The other four validation generators are not passed the option rather than
  being passed it and ignoring it: each has a metadata facility of its own, and where the metadata
  has to attach is exactly what had to be measured here. TypeBox is the obvious next one, because a
  TypeBox schema is a JSON Schema and there is no placement question at all. The `json-schema`
  generator does not read this either: it builds from the same analysis rather than from a zod schema,
  so there is nothing to read.

  `@drzl/analyzer` gains `Column.sqlType`, the column's type as the database declares it, from
  Drizzle's own `getSQLType()`: `varchar(255)`, `numeric(10, 2)`, `timestamp with time zone`,
  `text[]`, or an enum's type name. `dbType` could not answer this and was never meant to; it is a
  label with exactly one consumer, `isIntegerColumn`, and it calls `varchar`, `char` and `text` all
  `TEXT`. The two Drizzle majors disagree about an array and are reconciled: 0.4x wraps the column in
  a `PgArray` whose own answer is already `text[]`, while v1 leaves the class alone and raises
  `dimensions`, so the suffix is added from `arrayDimensions` when the type does not carry one. The
  field is absent, never guessed, where a builder cannot answer.

## 1.18.0

### Minor Changes

- 9ca760c: `drzl doctor`: a human-readable report of what DRZL **cannot** type or enforce in your schema, and
  what to do about each one.

  Not `drzl analyze`. That prints the whole `Analysis` as JSON and leaves the reader to know which
  fields mean trouble. `doctor` prints only what will silently not work, and both of its headline
  failure modes produce a generated file that exists, compiles and validates nothing: an untypeable
  column gets a validator accepting **any** value, and a CHECK constraint DRZL will not translate is
  simply absent from the output.

  ```
  DRZL doctor  src/db/schema.ts
  postgres, 1 table, 11 columns, 12 CHECK constraints

  Columns DRZL cannot type  (2)
    These get a validator that accepts any value.

    - Column "credit" on table "accounts" has no known type (SQL type numeric(12,2)), so its
      validator will accept any value.
      A customType has no runtime shape to read. Declare it with .$type<T>() and turn on
      typedColumns to give the validator the type.

  CHECK constraints DRZL does not enforce  (9)
    Your database still enforces these. Nothing DRZL generates does.

    - CHECK "age_or" on "accounts" is not translated: contains OR. Expression: age >= 18 OR age <= 65
  ```

  **The CHECK section reads something the analyzer does not know.** `parseCheck` lives in
  `@drzl/validation-core` and every validation generator calls it; the analyzer carries the raw
  expression through and has no opinion on it. So `Analysis.issues` cannot say "this constraint is in
  your schema and nothing DRZL emits enforces it", and until now nothing said it at all: `drzl
generate` prints a count of untypeable columns and is silent about constraints. Measured on a
  Postgres table carrying twelve CHECKs through all five generators, nine produced no enforcement in
  any of them and DRZL reported none of the nine.

  Three CHECK cases are distinguished, because their fixes differ: the parser declined the expression
  (with its own reason, `contains OR`, `right side is not a literal`); the expression names a column
  the table does not have; the expression compares an array or structured column against a scalar
  literal. A constraint DRZL **does** translate is not listed, so the ones that matter are not buried.

  Also reported: a table with no primary key, and a composite primary key. The service generator keys
  `getById`, `update` and `delete` on `primaryKey.columns[0] ?? 'id'`, so a table with neither a key
  nor an `id` column emits a service that does not compile (measured: three `TS2339` errors under
  `tsc --strict`), and a composite key emits one matching on part of the key.

  **Exit `0` by default, even with findings.** A schema carrying a `customType`, or a CHECK this
  parser will not guess at, is normal and usable, and a doctor that failed every pipeline reading one
  would be switched off within a week. `--strict` exits `2` when anything is reported, and `1` is
  reserved for the case where the schema could not be read at all. `--json` emits the report with a
  stable `kind` per finding, so CI can count one category without matching on prose.

  Analyzer changes that go with it:

  - **`Issue.path` is now set.** It has been declared since the interface existed and set by nothing,
    so a consumer wanting to group warnings by table had to read the names back out of the English in
    `message`. `DRZL_ANL_UNKNOWN_COLUMN` carries `table.column`; `DRZL_ANL_EXTRACONFIG`,
    `DRZL_ANL_RELATIONS`, `DRZL_ANL_REL_V2` and `DRZL_ANL_TABLE` carry the table.
  - **A Gel temporal column gets its own hint.** The six `cal::`/duration columns are left `unknown`
    on purpose: the value is an instance of a class from the `gel` package, which DRZL cannot import,
    so no generator could emit a check for it even knowing the name. They used to carry the generic
    "open an issue naming the column type so it can be modelled", which sends their author to file an
    issue the arm already answers. `customType` and genuinely unmodelled columns keep their own
    wording.

## 1.17.7

### Patch Changes

- 20af57e: An MSSQL `tinyint` is bounded where SQL Server bounds it, a Cockroach `bit(n)` stops being
  indistinguishable from a `varbit(n)`, and both dialects' bit columns stop being labelled `BINARY`.

  **`tinyint` on MSSQL accepted -1, 3.7, 256 and 9007199254740991.** Drizzle stamps
  `dataType: 'number uint8'` on `MsSqlTinyInt`, and the semantic range table named `int8`, `int16`,
  `int24`, `int32`, `int53`, `uint53` and `int64` and no `uint8`. The column fell through to the bare
  number arm, which labels it `NUMERIC`, states `integer: false` and applies the safe-integer bounds.
  MSSQL exists only on drizzle v1, so unlike MySQL's `tinyint` there was no class-name table behind it
  to supply the right answer.

  Measured on SQL Server 2022 (`mcr.microsoft.com/mssql/server:2022-latest`), one `tinyint` column,
  each value sent as its own INSERT:

  | value              | server                                  |
  | ------------------ | --------------------------------------- |
  | `-1`               | refused, Msg 220 arithmetic overflow    |
  | `0`                | accepted                                |
  | `255`              | accepted                                |
  | `256`              | refused, Msg 220                        |
  | `9007199254740991` | refused, Msg 8115                       |
  | `3.7`              | accepted, and the row reads back as `3` |

  So the column holds whole numbers from 0 to 255 and hands back nothing else: the five rows written
  above read back as 0, 1, 3, 255, 255. It is `TINYINT`, `integer: true`, `0` to `255` now.
  `drizzle-orm/zod` at 1.0.0-rc.4 bounds the same column identically and refuses `-1`, `3.7` and `256`,
  so official agrees with the server. Unsigned is the whole difference from `int8` beside it: SQL
  Server's `tinyint` holds 0 to 255 where MySQL's holds -128 to 127, and drizzle names the two
  accordingly. Swept over every column builder all six v1 cores export, MSSQL's `tinyint` is the only
  one stating `uint8`.

  **A Cockroach `bit(3)` accepted `''` and `'1'`.** The `exact` flag on a bit-string shape was computed
  as `codec === 'bit'`, which is Postgres's spelling, and Cockroach columns carry no codec at all, so
  both `bit` and `varbit` came back `exact: false` and a fixed-width column was described as a maximum.
  Measured on CockroachDB v24.3.5 (`cockroachdb/cockroach:v24.3.5`):

  | column      | value         | server                                                      |
  | ----------- | ------------- | ----------------------------------------------------------- |
  | `bit(3)`    | `''`          | refused, "bit string length 0 does not match type BIT(3)"   |
  | `bit(3)`    | `'1'`         | refused, length 1 does not match                            |
  | `bit(3)`    | `'10'`        | refused, length 2 does not match                            |
  | `bit(3)`    | `'101'`       | accepted, and SELECT hands back the string `'101'`          |
  | `bit(3)`    | `'1011'`      | refused, length 4 does not match                            |
  | `varbit(8)` | `''`          | accepted                                                    |
  | `varbit(8)` | `'1'`         | accepted                                                    |
  | `varbit(8)` | `'10101010'`  | accepted, and SELECT hands back `'10101010'`                |
  | `varbit(8)` | `'101010101'` | refused, "bit string length 9 too large for type VARBIT(8)" |

  `drizzle-orm/zod` at 1.0.0-rc.4 answers the same for both columns. `CockroachBit` is exact now and
  `CockroachVarbit` is not, discriminated on the class rather than on a codec neither of them has.

  **Both are labelled `BIT` rather than `BINARY`.** That label is the one this package gives a MySQL
  `binary(n)`, a run of arbitrary bytes handed over as a string, and a Cockroach bit column is a string
  of `0` and `1` like the Postgres `bit(n)` it shares an arm with. A `datetime` column in
  `{ mode: 'string' }` moved for the same reason: the semantic had no arm, so it reached the bare
  string arm and came back `TEXT`, while the class-name path already answered `TIMESTAMP` for the same
  0.4x column. Both relabels change no emitted output, verified rather than argued: the same analysis
  emitted through all five generators with the old label and the new one is byte-identical in every
  one.

  **The fixtures that hid this are built by drizzle now.** `gel-types.spec.ts` built its table out of
  `class GelInteger {}` and a bare `drizzle:Columns` object and never called `gelTable`, so it could
  only ever show that the analyzer agreed with a class list someone had typed out. It builds a real
  `gelTable` now, and it asserts that its fixture names every column builder `gel-core` exports, which
  is the check a hand-written list cannot make. `mssql` and `cockroach` had no analyzer fixture at all;
  they have one, built by `mssqlTable` and `cockroachTable` over every builder each core exports, which
  is what found both defects above. One of them was a fixture bug in its own right: the cockroach bit
  fixture passed `{ dimensions: 3 }`, which is Postgres's argument shape, and cockroach ignores it, so
  the column reaching the analyzer was a default `bit` of width 1 and the declared 3 never existed.

  No generator changed. The facts are stated on the `Column` and the existing `min`/`max`/`integer` and
  bit-string rendering carries them, in all five.

## 1.17.6

### Patch Changes

- 9ae621e: A `numeric(p, s)` column is bounded by the width it declares rather than by what a JS number can
  carry, its `mode: 'bigint'` spelling stops being described as a 64 bit integer, and Gel's two float
  columns stop refusing every value they store.

  **The declaration always carried the numbers and nothing read either of them.** `precision` and
  `scale` sit on the column object on both drizzle majors, so a `numeric(10,2)` and an unconstrained
  `numeric` were the same column to the analysis, and the number mode was bounded at
  +/-9007199254740991 for both. That is 2^53 on a column that stops at 10^8.

  Measured against PostgreSQL 18.3 through PGlite and MySQL 8.4.11 in Docker, both on the
  bound-parameter path a validator guards, and the two agree value for value:

  | column    | value                   | Postgres                      | MySQL                         |
  | --------- | ----------------------- | ----------------------------- | ----------------------------- |
  | `(10,2)`  | `99999999.99`           | accepts                       | accepts                       |
  | `(10,2)`  | `99999999.994`          | accepts, stores `99999999.99` | accepts, stores `99999999.99` |
  | `(10,2)`  | `99999999.995`          | refuses                       | refuses                       |
  | `(10,2)`  | `100000000`             | refuses                       | refuses                       |
  | `(10,2)`  | `2147483648`            | refuses                       | refuses                       |
  | `(10,2)`  | `9007199254740991`      | refuses                       | refuses                       |
  | `(20,0)`  | `99999999999999999999`  | accepts                       | accepts                       |
  | `(20,0)`  | `100000000000000000000` | refuses                       | refuses                       |
  | `numeric` | `1e40`                  | accepts                       | n/a                           |

  Postgres answers `22003 numeric field overflow` on every refusal and MySQL
  `ER_WARN_DATA_OUT_OF_RANGE`. So both databases enforce the declared width, and `drizzle-zod` reads
  neither number: **DRZL now disagrees with both official validators on this column, deliberately, and
  the database is why.** The bound is the largest value the column can hold, `(10^p - 1)` shifted
  right by `s` places.

  One divergence is left in on purpose and is measured rather than assumed. Both servers round to the
  scale before checking the integer digits, so both accept `99999999.994` and store `99999999.99`. The
  accepted set is open at the top and no inclusive bound describes it; the one chosen is exactly the
  set of values the column can hold and hand back, so a select schema accepts every row the column
  returns and the band an insert schema turns away is the band the server would have rounded away.

  **`mode: 'bigint'` was described as an int64 column.** Drizzle v1 stamps `dataType: 'bigint int64'`
  on all four dialects' bigint-mode classes, so a `numeric(20,0)` was bounded at
  +/-9223372036854775807 and labelled `BIGINT`. That column accepts `18446744073709551615` and twenty
  nines on both servers, so the emitted schema refused values the column stores and returns on every
  read. It is a `NUMERIC` column bounded by its own precision now, and on drizzle 0.4x, where it
  carried no bound at all, by the same one.

  **A bare `decimal` on MySQL and SingleStore is `decimal(10,0)`.** Measured:
  `create table dd (v decimal)` reports `decimal(10,0)` in `information_schema`, and the column accepts
  `9999999999` while refusing `10000000000` and `9007199254740991`. It takes that width rather than the
  safe-integer fallback. Postgres's bare `numeric` really is unconstrained and keeps the fallback.
  SQLite takes no bound at all: `NUMERIC` there is an affinity rather than a type, and measured through
  `node:sqlite` a `numeric` column stores `1e300` and `1e32` as REALs and hands each back, so even the
  safe-integer bound would refuse rows it returns.

  **The infinity question reopened and moved.** `numeric` in `{ mode: 'number' }` stated
  `allowsInfinity: false` for every declaration, and the recorded reason was that nothing read
  precision, so an unconstrained `numeric` and a `numeric(10,2)` could not be told apart. They can now:
  measured through PGlite, an unconstrained `numeric` stores and returns `Infinity` and `-Infinity`
  while a `numeric(10,2)` answers `22003` for either, and both take `NaN`. Each declaration says what
  its own server does. A column carrying a precision is unchanged.

  **Gel's `real` and `doublePrecision` were typed `number` and described no further.** Both came back
  labelled `NUMERIC` with no range, no `integer` flag and nothing about the non-finite doubles.
  Measured on a live Gel 7.1 through the `gel` client, casting a literal so the server parses it, and
  again through a stored property on a real object type:

  - `std::float32` and `std::float64` both store `nan`, `inf` and `-inf` and hand all three back
    unchanged. Every read of such a row used to fail validation.
  - `std::float32` accepts `3.4028235677973366e38`, stores it as `3.4028234663852886e38`, and refuses
    `3.402823567797337e38` and `1e300` with "is out of range for type std::float32". That edge is
    Postgres's exactly, to the double, so `real` takes the constant this package already carries for a
    Postgres `real`.
  - `std::float64` took `1e300` and `Number.MAX_VALUE` faithfully, so it carries no finite bound, and
    the two are labelled `REAL` and `DOUBLE` rather than both `NUMERIC`.

  **Both analyzer paths move together.** The v1 codec path and the drizzle 0.4x class-name path
  compute the bound with the same function off the same column, so a schema cannot change when a user
  upgrades drizzle. That agreement is asserted per dialect through the real analyzer.

  No generator changed. The facts are stated on the `Column` and the existing `min`/`max`/`integer`/
  `allowsNaN`/`allowsInfinity` rendering carries them, in all five.

## 1.17.5

### Patch Changes

- 5371d51: A TypeBox select schema stops accepting a row that never mentions a column it declares, and two
  SQLite classes the drizzle-orm 0.4x path could not name are named.

  **The hole was a kind check, not a missing `required`.** Measured on TypeBox 0.34.52 rather than
  reasoned about: `Value.Check` on an object visits every property named in `required` with
  `value[key]`, which is `undefined` when the key is absent, and `Type.Unknown()` accepts `undefined`
  along with everything else. The only thing that then refuses the row is a guard beside that visit,
  `ExtendsUndefinedCheck(property) || IsAnyOrUnknown(property)`, and `IsAnyOrUnknown` reads the
  property's `Kind`. So a bare `Type.Unknown()` keeps its key and
  `Type.Union([Type.Unknown(), Type.Null()])` does not: its kind is `Union`, the guard never fires,
  and the union's own check passes on `undefined` through the unknown arm. `TypeCompiler` agrees with
  `Value.Check` on every case, so neither entry point caught it.

  The `required` array named the key the whole time. Both the emitted source and the serialised JSON
  Schema said the key was required, and one of them was not, which is why this was invisible to
  anything that read the output instead of running it.

  **What changes in the generator.** A nullable column whose type nothing can name no longer gets the
  null union. `Type.Unknown()` already accepts `null`, so the union added no value and took the key
  away. This reaches a `customType`, a column the analyzer could not name, an `any` column and a
  typed json one, each alone or inside the `Type.Unsafe<T>` that `typedJson` and `typedColumns` emit,
  since `Type.Unsafe` copies the wrapped schema's kind. Nothing is lost: the runtime check admits the
  same set of values, and the static type does too, because a bare unknown already includes `null` and
  a narrowed one takes its type from drizzle's own `$inferSelect`, which spells a nullable column
  `T | null` on its own.

  A nullable **array** of unknowns keeps its union, because `Type.Array(...)` has its own kind and
  never had the hole. `insert` and `update` are unaffected: an absent key there is legitimate and is
  decided by `Type.Optional`, which lets the key go missing over an unknown exactly as it should. The
  emitted field shrinks from `Type.Union([Type.Unknown(), Type.Null()])` to `Type.Unknown()`.

  The zod, valibot, ArkType and JSON Schema generators do not change. All four already required the
  key for their own nullable unknown.

  **What changes in the analyzer.** Two SQLite classes fell off the end of the 0.4x class-name path
  and came back `unknown`, so every generator emitted a schema that accepts any value at all. Both
  answers are taken from drizzle's own mappers on 0.45.2 and both match what v1 already says about the
  same column:

  - `blob({ mode: 'buffer' })` builds a `SQLiteBlobBuffer`, whose `mapFromDriverValue` hands the
    driver's Buffer straight back, so it is described as a buffer. A bare `blob()` is the same class
    on this major and is described the same way; on v1 a bare `blob()` builds a `SQLiteBlobJson`
    instead, and each major is reported as it is.
  - `integer({ mode: 'timestamp' })` and `integer({ mode: 'timestamp_ms' })` are one class,
    `SQLiteTimestamp`, and one type: both hand back a `Date`, differing only in the scale of the
    integer on the wire, which `mapFromDriverValue` consumes and no validator ever sees. The arm that
    used to answer this tested `config.mode === 'timestamp'` and named only the first, so the second
    was unknown. Keying on the class covers both.

  A `SQLiteBlob` class does not exist on either major, which is why a real `blob()` reached neither
  that arm nor anything else.

  Naming those two closes the TypeBox key hole for them as a side effect. It does not close it in
  general, which is why the generator changed as well: a nullable `customType` has no runtime shape to
  read on either major and is unnameable by design.

## 1.17.4

### Patch Changes

- 82c14d0: Postgres float columns accept `NaN` and the infinities they actually store.

  `real` and `double precision` hold `NaN`, `Infinity` and `-Infinity`, and Postgres hands all three
  back on SELECT. Every emitted schema refused them, so reading a row holding one failed validation on
  a column behaving exactly as documented. That is the read path, which no application can avoid.

  No range could have fixed it. A `>=`/`<=` pair refuses `Infinity` whatever the numbers are and `NaN`
  compares false against both ends, so the fact is now carried on the column as `allowsNaN` and
  `allowsInfinity` and each generator renders it as a union beside the range. The range is unchanged
  and still describes the column's finite values, so a `real` still refuses `1e300`.

  Measured against PostgreSQL 18.3, on the bound-parameter path a validator guards:

  ```
  real, double precision   NaN, Infinity and -Infinity all stored and returned unchanged
  numeric (no typmod)      the same three, faithfully
  numeric(10,2)            NaN faithful; either infinity refused, 22003 numeric field overflow
  integer, bigint          all three refused
  ```

  **What changes for you.** On Postgres, a `real` or `double precision` column's schema now accepts
  `NaN`, `Infinity` and `-Infinity`. A `numeric({ mode: 'number' })` column accepts `NaN` and keeps
  refusing both infinities: nothing in the analysis reads a column's precision or scale, so an
  unconstrained `numeric` and a `numeric(10,2)` are indistinguishable, and admitting the infinities
  would promise what the server refuses for the commoner of the two. Integer columns are untouched,
  because Postgres refuses all three there. MySQL and SQLite are untouched; SQLite returns both
  infinities and silently turns `NaN` into NULL, which is a separate answer that has to arrive whole.

  The JSON Schema generator does not change. JSON has no `NaN` and no `Infinity`, so there is nothing
  for it to admit.

## 1.17.3

### Patch Changes

- fec7c87: `bit`, `geometry` and SingleStore's `vector` are described instead of returning `unknown`.

  The last of the classes the drizzle-orm 0.4x path could not name, found by the analyzer fuzzer. Each
  emitted a validator that accepted any value at all.

  The answers come from drizzle's own mappers, and two of the four are not what the name suggests:

  ```
  bit(3)                 SELECT gives "101"        a string of digits
  geometry()             SELECT gives [1,2]        a tuple
  geometry({mode:'xy'})  SELECT gives {x:1,y:2}    a different class entirely
  ss vector(3)           SELECT gives [1,2,3]      a number array
  ```

  v1 already answered all four correctly from its codec, so the two majors agree again rather than
  this being a new opinion.

  **What changes for you.** A `bit` column's schema now requires a string of exactly the declared
  width. A `geometry` column requires a two-number tuple, or an object of `x` and `y` in `xy` mode. A
  SingleStore `vector` requires an array of numbers of the declared length. All four previously
  accepted anything.

  One consequence beyond the types: a nullable column that could not be named emitted a union
  containing `unknown`, and TypeBox lets such a key go missing, so a row omitting the column validated
  against the select schema. Naming these columns closes that for every Postgres case.

## 1.17.2

### Patch Changes

- a13c900: The pgvector family is described instead of coming back `unknown`.

  `vector`, `halfvec` and `sparsevec` were all `unknown` on drizzle-orm 0.4x, so their validators
  accepted any value at all, and `halfvec` was `unknown` on v1 as well. Found by the analyzer fuzzer,
  which was built for exactly this shape of defect.

  The answers come from drizzle's own mappers rather than from the type names, and the three do not
  agree with each other:

  ```
  vector(3)     SELECT gives [1,2,3]          INSERT sends "[1,2,3]"
  halfvec(3)    SELECT gives [1,2,3]          INSERT sends "[1,2,3]"
  sparsevec(3)  SELECT gives "{1:1.5,3:2}/3"  INSERT sends "{1:1.5,3:2}/3"
  ```

  So `vector` and `halfvec` are `number[]` carrying their dimension count, and `sparsevec` is a
  `string`. Typing the sparse one as a vector for symmetry would have rejected every row the database
  returns, which is the defect the family was filed under to begin with.

  **What changes for you.** A `vector` or `halfvec` column's schema now checks that the value is an
  array of numbers of the declared length, where it previously accepted anything. A `sparsevec` column
  now requires a string.

## 1.18.0

### Minor Changes

- 8cc4de8: `point({ mode: 'xy' })` and `line({ mode: 'abc' })` are described as the objects they are, on both
  drizzle-orm majors.

  **`minor`, not `patch`.** The emitted TypeScript type of an object-mode `point` changes from
  `string` (0.4x) or `[number, number]` (v1) to `{ x: number; y: number }`, and of an object-mode
  `line` to `{ a: number; b: number; c: number }`. Code written against the old output does not
  compile against the new. `CONTRIBUTING.md` asks for a bump above patch to be called out, and this is
  the call-out.

  **What changes for a user, in one sentence.** If you have a `point({ mode: 'xy' })`,
  `line({ mode: 'abc' })` or `geometry({ mode: 'xy' })` column, your select schema stops rejecting
  every row the driver returns, and your insert schema stops accepting a value the database refuses.
  Nothing else moves: the tuple modes of the same three builders are untouched, and no other column
  type reaches the code that changed.

  ### It was wrong on both majors, in two different ways

  The two modes of these builders return different JavaScript values, and neither major's description
  separated them.

  On 0.4x there is no `codec` to read, so the column reaches the analyzer by class name, and a coarse
  `/Point|Line/i` answered `string`. That regex was written for the two tuple classes and was catching
  four: swept over every builder `pg-core` exports on 0.45.2, in every mode, it matches
  `PgPointTuple`, `PgLineTuple`, `PgPointObject` and `PgLineABC`, and `string` is wrong for all four.
  The tuple pair was fixed in `@drzl/analyzer@1.15.0`; this is the other half, and the regex is now
  gone rather than narrowed.

  On v1 the column states `dataType: 'object point'` while the tuple mode beside it states
  `'array point'`, and the analyzer read only the second word. Both modes reached one arm and came
  back as tuples, so a v1 select schema for an object-mode column rejected every row.

  ### The database settles it, not the first-party module

  Asked of a real Postgres through PGlite, on drizzle 0.45.2 and again on 1.0.0-rc.4, on a `point`
  and a `line` column:

  | value passed to insert | rendered by drizzle     | server                                 |
  | ---------------------- | ----------------------- | -------------------------------------- |
  | `{ x: 1.5, y: -2.25 }` | `(1.5,-2.25)`           | stored, and read back as `{ x, y }`    |
  | `{ a: 1, b: 2, c: 3 }` | `{1,2,3}`               | stored, and read back as `{ a, b, c }` |
  | `[1, 2]`               | `(undefined,undefined)` | `invalid input syntax for type point`  |
  | `'1,2'`                | `(undefined,undefined)` | `invalid input syntax for type point`  |
  | `{ x: 1 }`             | `(1,undefined)`         | `invalid input syntax for type point`  |
  | `{ x: 1, y: 2, z: 3 }` | `(1,2)`                 | stored: the unlisted key is ignored    |

  `mapToDriverValue` reads `.x`/`.y` off whatever it is handed, which is why a tuple and a string are
  not rejected in JavaScript but produce a literal the server refuses.

  So every named field is required and unlisted keys are not refused: the emitted object is
  `z.object`/`v.object`/`Type.Object` rather than the strict form, which would turn away a write the
  column accepts.

  ### What each generator emits

  | generator     | emitted for `point({ mode: 'xy' })`                   |
  | ------------- | ----------------------------------------------------- |
  | zod           | `z.object({ x: z.number(), y: z.number() })`          |
  | valibot       | `v.object({ x: v.number(), y: v.number() })`          |
  | typebox       | `Type.Object({ x: Type.Number(), y: Type.Number() })` |
  | arktype       | `type({ "x": "number", "y": "number" })`              |
  | JSON Schema   | `type: 'object'` with both fields `required`          |
  | service types | `{ x: number; y: number }`                            |
  | oRPC          | the zod or valibot form above; `unknown` for arktype  |

  ArkType is the one that is not a string. Its definition DSL cannot state an object at all,
  `type({ p: '{ x: number, y: number }' })` throws `'{' is unresolvable`, and it throws at import, so
  the field is emitted as a `type(...)` instance with `.array()`, `.or("null")` and an optional key
  around it. In the oRPC generator, where every field value is a quoted DSL fragment that has to
  compose with the nullable and optional wrappers, ArkType keeps `unknown` for the same measured
  reason it already keeps it for a tuple.

  ### Still not stated

  Postgres refuses a line whose A and B are both zero, `invalid line specification`, and accepts
  `{ a: 0, b: 1, c: 0 }` beside it. No column shape carries a cross-field rule, so the insert schema
  still promises that one write. It is pinned as a measured gap in
  `packages/cli/test/point-object-mode.e2e.spec.ts` rather than left as a remark.

- f019b03: `require('@drzl/…')` now reaches the CommonJS build, which is what these packages have been
  shipping and could not deliver.

  Every one of these packages built a `dist/index.cjs` and then published a manifest that could not
  name it. Ten had no `exports` map at all, so `require('@drzl/generator-zod')` fell through to
  `main`, which pointed at `dist/index.js` beside `"type": "module"`: an ES module. On Node 20.19 and
  Node 22.12 and later, `require()` loads one anyway, so it worked and the `.cjs` sat unused. Below
  those two versions it threw, against an `engines.node` of `>=18.17.0`:

  ```
  ERR_REQUIRE_ESM: require() of ES Module
    /app/node_modules/@drzl/generator-zod/dist/index.js from /app/probe.cjs not supported.
  ```

  Measured on a real install of the packed tarballs: broken on node 18.20.8, 20.18.3 and 22.11.0,
  working on 20.19.6, 22.22.0 and 24.19.0. The ESM half was never affected, and a Node 18 consumer who
  used `import` got correct output from all seven generators, which is why the floor stays at
  `>=18.17.0` rather than being raised: the packages really do run there, and the manifest was what
  was wrong.

  Each package now declares both entries:

  ```json
  "exports": {
    ".": {
      "import": { "types": "./dist/index.d.ts", "default": "./dist/index.js" },
      "require": { "types": "./dist/index.d.cts", "default": "./dist/index.cjs" }
    }
  }
  ```

  `@drzl/analyzer` was the one package whose `require` condition already named its `.cjs`, so it
  loaded. Its single shared `types` still handed a CommonJS consumer the ESM declarations, and
  `tsc --moduleResolution node16` rejected that with TS1479. It gets the same nested shape.

  **What can break.** These are minors rather than patches for two reasons, both about consumers
  doing something no DRZL documentation shows.

  An `exports` map is a gate: `@drzl/validation-core/dist/index.js` and any other path inside the
  package used to be importable and no longer is. Only the package root is a supported entry, and now
  that is enforced rather than merely intended.

  `main` moves from `dist/index.js` to `dist/index.cjs`, so a bundler old enough to ignore `exports`
  now picks up the CommonJS build. A `module` field pointing at `dist/index.js` is published beside
  it, which is what every bundler that predates `exports` reads first, so this only changes what the
  few that read neither would resolve.

  A consumer on Node 20.19 or newer who already used `require` gets the CommonJS bundle where they
  previously got the ES module through Node's interop. The named exports and `default` are the same
  either way, and `__esModule` is still true.

## 1.17.1

### Patch Changes

- 6e551ca: A MySQL or SingleStore enum column is described as the string it is, on drizzle-orm 0.4x.

  Those two dialects give an enum its own column class and state no `codec`, so the class-name map is
  the only path, and it had an arm for `PgEnumColumn` and none for the other two. The column came back
  `tsType: 'unknown'` while carrying a full `enumValues` array.

  **The emitted validator was never wrong.** Every generator reads `enumValues` before it reads
  `tsType`, so a MySQL enum column has always produced a real enum of exactly its members. What was
  wrong was the description, and the description reached you anyway, through the untyped-column
  warning:

  ```
  Column "m_enum" on table "t" has no known type (SQL type enum('a','b','c')),
  so its validator will accept any value.
  ```

  The emitted schema accepted exactly three values. A warning that is wrong about the one column it
  names teaches you to skip the true ones, which is the cost this fix is really paying off.

  Nothing about the generated output changes. `drizzle-orm@1.0.0-rc.4` already answered `string` for
  the same column, so the two majors now agree, and the cross-major diff that carried the
  disagreement has one fewer filed defect.

## 1.17.0

### Minor Changes

- d8eb257: A MySQL or SingleStore `binary(n)`/`varbinary(n)` column is a string, and its schemas stop rejecting
  every row.

  The same wrong answer took two forms, one per drizzle major. On 0.4x the analyzer read the word
  "Binary" out of the class name and typed all four column builders as `Uint8Array`; on v1 it read the
  `string binary` dataType those columns share with a Postgres `bit(n)` and gave them a bit string, so
  all five generators emitted `^[01]*$` capped at n. Both are wrong about the same thing, and it was
  settled by asking a live MySQL 8.4 through drizzle on both majors rather than by reading any of the
  three layers in between:

  ```
  raw mysql2          vbin -> Buffer <00 ff 41>
  drizzle 0.45.2      vbin -> string, 3 code points, instanceof Uint8Array false
  drizzle 1.0.0-rc.4  vbin -> string, identical
  ```

  Measured through the emitted modules against that server, before and after, on both majors: the old
  schemas rejected **every** row the column returned in zod, valibot, arktype and typebox, and the new
  ones accept every one of them. The JSON Schema generator accepted them on 0.4x only by accident,
  because `contentEncoding: 'base64'` is an annotation no validator enforces.

  The declared width means two different things depending on direction, and both were measured:

  - **out**, the decode is lossy, so n bytes become at most n code points. `<ff ff ff>` stored in a
    `varbinary(3)` comes back as 3 characters that re-encode to 9 UTF-8 bytes, so a byte cap on a
    select schema refuses a row the column itself returned.
  - **in**, the server counts the encoded bytes. A `varbinary(8)` takes 8 ascii characters and refuses
    9, and takes 2 emoji (8 bytes) and refuses 3 (12 bytes), so a character cap on an insert schema
    promises a write the server refuses.

  So the column now carries a `{ kind: 'byteString', length }` shape and each generator picks the
  measurement its mode needs: characters on select, bytes on insert and update. Over a pool of writes
  against the live server, the four typed generators went from 16 disagreements with it to 0 on each
  major.

  **What changes for you.** A select schema for one of these columns now accepts the string your
  driver hands you and rejects a `Uint8Array`, which is the opposite of the 0.4x behaviour. An insert
  schema accepts any string inside the byte budget, including the empty string and anything that is
  not a run of `0` and `1`, and rejects one that is too long in bytes. `Column.tsType` for these four
  builders is `'string'` and `Column.dbType` is `'BINARY'` on both majors, where 0.4x used to say
  `Uint8Array`/`BLOB`; the declared width moved off `maxLength` and onto the shape.

  **What does not change.** A Postgres `bit(n)` and a Cockroach `bit(n)`/`varbit(n)` keep the bit
  string, which is correct for them. MSSQL `binary`/`varbinary` report `object buffer` and were never
  on this path. Gel `bytes` really does hand back a Buffer and stays a `Uint8Array`. The JSON Schema
  generator states the code-point cap in every mode, since JSON Schema has no keyword that counts
  bytes; that is a necessary condition on insert rather than the whole one.

  `drizzle-orm/zod` emits a bare unbounded string for these columns on 0.4x and the same rejects-every-row
  bit string on v1, so this output is deliberately neither.

### Patch Changes

- 1af970b: `decimal` and `numeric` are typed by their mode on drizzle-orm 0.4x, instead of every mode being a
  number.

  Drizzle gives each mode its own class, and the class-name path folded all three into one regex,
  `/Decimal|Numeric|Float|Double|Real/i`, which answered `number` for every one of them. Two of the
  three then rejected every row the database hands back, and their insert schemas rejected the value
  the driver wants. Read back through `db.select()` from a real MySQL 8.4.11 over mysql2, on a
  `decimal(10,2)` holding `'1234.56'` and a `decimal(20,0)` holding `'9007199254740993'`:

  ```
  mode              class                 driver returns     0.4x said   0.4x says
  (default/string)  MySqlDecimal          '1234.56'          number      string
  mode: 'number'    MySqlDecimalNumber    1234.56            number      number
  mode: 'bigint'    MySqlDecimalBigInt    9007199254740993n  number      bigint
  ```

  The same three modes measured identically on Postgres through PGlite and on SQLite through
  better-sqlite3, and official `drizzle-zod` 0.8.3 accepts exactly those three types on the same three
  columns and refuses the other two on each.

  **What changes for you.** On drizzle-orm 0.4x:

  - MySQL and SingleStore `decimal()` and `decimal({ mode: 'string' })` emit a string schema, matching
    `numeric` on Postgres, which has been a string here for exactly this reason.
  - MySQL and SingleStore `decimal({ mode: 'bigint' })` emit a bigint schema.
  - SQLite `numeric({ mode: 'number' })` and `numeric({ mode: 'bigint' })` were `unknown`, so their
    validators accepted anything; they now emit a number and a bigint schema.
  - Postgres `numeric({ mode: 'bigint' })` was already a bigint but was labelled `dbType: 'BIGINT'`,
    picked up from the arm meant for `bigint` columns. It is `'NUMERIC'` now. Nothing generated
    changes: `dbType` is read outside the analyzer only by `isIntegerColumn`, which asks whether it is
    exactly `'INTEGER'`.

  **What does not change.** `decimal({ mode: 'number' })` and `numeric({ mode: 'number' })` stay
  numbers on every dialect; that mode was the one the old answer got right. Nothing on drizzle-orm v1
  moves, since `describeV1Column` already reads the mode off `dataType` and got all three right. The
  `numeric` format check stays attached on v1 only, so a 0.4x string schema is a bare string and still
  takes `'hello'`, as the Postgres one already did.

## 1.16.0

### Minor Changes

- bfda92d: A view in your schema now produces schemas on drizzle-orm 0.x, as it already did on 1.0.0.

  On every 0.x release a view answers `undefined` to `drizzle:Columns`, `drizzle:Name` and
  `drizzle:Schema`; its columns and its name live only in `Symbol.for('drizzle:ViewBaseConfig')`. On
  1.0.0 `View` declares all three as getters over that same config. The analyzer identifies a
  table-like export by asking for `drizzle:Columns`, so on 0.x it skipped every view, and said
  nothing about it. `@drzl/analyzer` and `@drzl/cli` both depend on `drizzle-orm@^0.45.2`, so the
  broken major was the default one.

  Probed with a fresh install of each: invisible on 0.29.5, 0.33.0, 0.36.4, 0.39.3, 0.44.7, 0.45.0
  and 0.45.2; visible on 1.0.0-beta.1, beta.24, rc.1 and rc.4. Every dialect with a view API is
  affected: `pgView`, `pgMaterializedView`, `mysqlView` and `sqliteView`, in their query-builder,
  explicit-column-list, `.existing()` and schema-qualified forms alike.

  **What changes for you.** On 0.x, a schema file with views now emits a module per view and a line
  per view in the barrel, where it emitted nothing before. A fixture of 2 tables and 7 views went
  from 3 emitted files to 10. A file of nothing but views also stops reporting
  `dialect: unknown` with a spurious `DRZL_ANL_DIALECT` warning, because the loop that identifies
  the dialect read the raw symbol rather than going through the resolver, and was the one read site
  a fallback in the resolver did not reach.

  The measured target was parity, and it is met: on a fixture covering join, aggregate, `.existing()`,
  schema-qualified and materialized views, 0.45.2's analysis is byte-identical to 1.0.0-rc.4's, and
  so is the emitted zod. 1.0.0-rc.4's own analysis is unchanged by this release.

  **A SQLite view is now read-only.** SQLite refuses every write to a view, measured with
  `node:sqlite`: `insert`, `update` and `delete` all fail with `cannot modify <name> because it is a
view`. That is the argument `readOnly` already makes for a materialized view, so a `sqliteView` now
  carries it too and gets a select schema and nothing else. Postgres and MySQL both accept a write to
  a simple auto-updatable view, verified against a real server on each, so their plain views are
  unchanged.

  **Two things a view inherits from Drizzle that the server does not agree with**, both already
  present on 1.0.0 and neither addressed here. A view's columns keep the base column's `notNull` and
  its `primary`, because that is what Drizzle records in `selectedFields`. Postgres reports every view
  column nullable, so `SelectuserOrdersSchema` rejects `{"userId":2,"userName":"bob","total":null}`,
  a row PGlite really returned from a `LEFT JOIN` view. MySQL agrees for the join column and disagrees
  for the simple view's, computing nullability per column. Neither reports a primary key on a view,
  while DRZL reports one for the join view and the service and oRPC generators build by-id, update and
  delete endpoints on it. Both are filed.

  New export: `isDrizzleView(val)`, which asks `drizzle:ViewBaseConfig` rather than
  `drizzle:IsDrizzleView`; the latter looks like the obvious question and was only introduced in
  drizzle-orm 0.39.0.

### Patch Changes

- 2dccd51: Seven Gel column types are described from what a live Gel server actually returns.

  `boolean()` had no case in the analyzer's Gel arm at all and fell off the end to `unknown`, so every
  generator emitted a field that refused nothing. The six `cal::` and duration columns were typed
  `string`, which is worse: a wrong type rejects every row rather than accepting every value.

  Measured on a live Gel 7.1 (`geldata/gel:7`, `sys::get_version_as_str()` -> `7.1+08db576`) through
  `drizzle-orm/gel` 0.45.2 on `gel@2.2.0`, writing one row and reading it back:

  ```
  column        gel-core declares        SELECT hands back    INSERT accepts
  boolean       boolean                  boolean  true        -
  timestamp     LocalDateTime            LocalDateTime        LocalDateTime
  localDate     LocalDate                LocalDate            LocalDate
  localTime     LocalTime                LocalTime            LocalTime
  dateDuration  DateDuration             RelativeDuration     DateDuration
  relDuration   RelativeDuration         RelativeDuration     RelativeDuration
  duration      Duration                 RelativeDuration     Duration
  timestamptz   Date        (control)    Date                 -
  decimal       string      (control)    string  '12.34'      -
  ```

  A string is refused on insert by all six and returned by none, so `string` was wrong in both
  directions, not merely loose. `dateDuration` and `duration` contradict drizzle's own `.d.ts` on the
  way out and agree with it on the way in; the server is the arbiter for both halves.

  **What changes for you.** A Gel `boolean()` column now emits a real boolean check: `'yes'`, `12345`
  and `{ a: 1 }` were accepted before and are rejected now. The six temporal columns now report
  `tsType: 'unknown'`, so their emitted field goes from a string check that rejected every row to one
  that accepts the value the driver hands back, and each raises a `DRZL_ANL_UNKNOWN_COLUMN` warning
  naming its Gel type (`cal::local_datetime`, `cal::local_date`, `cal::local_time`, `dateDuration`,
  `edgedbt.relative_duration_t`, `duration`).

  **Why `unknown` and not a class name.** The value is an instance of a class from the `gel` package,
  which DRZL cannot import, so no generator can emit a check for it. A tsType naming the class would
  also suppress the unknown-column warning, which fires on `unknown`. Stating nothing and saying so is
  the honest answer; the check itself stays open and is tracked separately.

  **What does not change.** `integer`, `smallint`, `bigintT`, `bigint`, `text`, `uuid`, `json`, `real`,
  `doublePrecision`, `decimal`, `bytes`, `timestamptz` and `.array()` are all unaffected, and every one
  of them was read out of the same row.

- 194eb72: `mssql` and `cockroach` columns no longer lose their boolean and string families to `unknown`.

  Both cores arrived with Drizzle v1 and neither had a fixture anywhere in this repository. Measured
  by running the real analyzer over a real `mssqlTable` and a real `cockroachTable` on
  drizzle-orm 1.0.0-rc.4: **7 of 23 mssql columns and 6 of 27 cockroach columns came back
  `tsType: 'unknown'`**, and all thirteen were booleans or strings.

  ```
  mssql       flag(bit) name(varchar) nname(nvarchar) code(char) ncode(nchar) body(text) nbody(ntext)
  cockroach   flag(boolean) name(varchar) code(char) body(text) str(string) tags(text[])
  ```

  `describeV1Column` recognised a v1 column by its `codec` or by the semantic half of its `dataType`.
  Swept across every column builder the two cores export, 22 and 27 of them, **not one states a
  codec**, and those thirteen state a bare `dataType` with no semantic half either: a `bit` says
  `boolean`, and `varchar`/`nvarchar`/`char`/`nchar`/`text`/`ntext`/`string` all say `string`. That is
  indistinguishable from a Drizzle 0.4x column, so all thirteen fell to the class-name path, which has
  arms for Pg, MySql, SingleStore and Gel and none for these two. `drizzle:entityKind` is now a third
  v1 marker, sound for exactly these two because `mssql-core` and `cockroach-core` ship only on v1:
  the strings `MsSql` and `Cockroach` appear nowhere in the installed 0.45.2 package.

  The emitted validators accepted every value for those columns. Executed, not read, across all five
  generators, against values two real servers handed back or refused: 25 of 50 mssql probes and 25 of
  60 cockroach probes were wrong before, and 0 of each after. SQL Server 2022 refuses `'yes'` for a
  `bit` and refuses a 121st character in a `varchar(120)`; CockroachDB v24.3 refuses `1` for a `bool`
  and refuses a bare string for a `string[]`. Every one of those was accepted by the generated select
  and insert schemas in zod, valibot, arktype, typebox and JSON Schema.

  A cockroach `real` is also now bounded where Postgres bounds one rather than where MySQL does.
  `information_schema` reports its `crdb_sql_type` as `FLOAT4` and it speaks the Postgres wire
  protocol, so it carries the Postgres read-back this package already records: measured on v24.3,
  inserting the largest finite float32 makes the column hand back `3.4028235e+38`, a _larger_ double,
  so the MySQL bound refused a row the column had just returned. MSSQL keeps MySQL's bound, which is
  where falling through already put it and which SQL Server 2022 confirms: a `real` stores
  `3.4028234663852886e38` and refuses the next candidate up with an arithmetic overflow.

  **What changes for you.** If you generate from an mssql or cockroach schema, those columns now
  produce a real validator instead of one that accepts anything, and the `DRZL_ANL_UNKNOWN_COLUMN`
  warning they raised is gone. Input that only ever validated because nothing was checking it will
  now be rejected, which is the point. No other dialect is affected: the new marker only matches
  class names those two cores own.

## 1.15.0

### Minor Changes

- 6fbdb22: Fixes two defects on drizzle-orm 0.4x, which is what `npm install drizzle-orm` still serves and
  what this workspace itself depends on, and corrects the bounds on inexact numeric columns on
  **both** majors.

  **`minor`, not `patch`.** The emitted TypeScript type of a `point` column changes from `string` to
  `[number, number]`, and of a `line` from `string` to `[number, number, number]`. Code written
  against the old output does not compile against the new. `CONTRIBUTING.md` asks for a bump above
  patch to be called out, and this is the call-out.

  **What changes for a user, in one sentence each.**

  - A `point` or `line` column: your select schema stops rejecting every row and your insert schema
    stops accepting a string the column cannot be given. On 0.4x only; v1 was already right.
  - A `real`, `double precision`, `float` or `double` column: your schema stops rejecting large
    values the column holds. This is a change on **both** majors, and most of it widens: an 8 byte
    float loses its bound entirely on both, and a 4 byte float on **v1** moves from `drizzle-zod`'s
    `+/-8388607` to a far wider one. **On 0.4x a 4 byte float is a narrowing**, because it had no
    bound there at all. `1e300` and `3.5e38` validated in a `real` before and are refused now, as is
    `Infinity` in valibot and arktype, which is the one value in that set the column really holds and
    which has its own section below. Nothing else that validated before stops validating.
  - A `numeric({ mode: 'number' })` column on 0.4x: newly bounded to the safe-integer range, which
    is a narrowing. A value above 9007199254740991 that validated before is refused now. It could not
    round-trip through a JS number anyway, and both drizzle majors and `drizzle-zod` emit the same
    bound.

  ### point and line were typed `string` on 0.4x

  0.4x carries no codec, so those columns reach the analyzer by class name, and a coarse
  `/Point|Line/i` answered `string` for a value the driver hands back as a tuple. A real Postgres
  settles it rather than the first-party module: drizzle 0.45.2 maps `[1, 2]` to the literal `(1,2)`,
  the column takes it and `mapFromDriverValue` returns `[1, 2]`; the string `"1,2"` is mapped to
  `(1,,)`, because `mapToDriverValue` indexes the value by position, and Postgres refuses it with
  `invalid input syntax for type point`. `point()` is now `[number, number]` and `line()`
  `[number, number, number]`, matching what the analyzer already emitted on v1.

  ### The bound on an inexact numeric column is the database's, not drizzle-zod's

  `real`, `double precision` and `numeric({ mode: 'number' })` on Postgres, `real`, `double` and
  `float` on MySQL and SingleStore, and `real` on SQLite carried no bound at all on 0.4x. The first
  pass at this adopted `drizzle-zod`'s numbers, and asking the database showed they are not limits of
  anything:

  - a `real` column stores 8388608, 9000000, 1e9 and 2147483648 and returns each unchanged, and holds
    every integer exactly up to 16777216. `drizzle-zod` bounds it at +/-8388607, so that bound
    refuses rows the column hands back.
  - a `double precision` column accepted every finite JavaScript number, measured to
    `Number.MAX_VALUE`, and returned each identical. `drizzle-zod` bounds it at +/-140737488355327,
    which refuses 1.75e15, an ordinary microsecond epoch.

  So the bounds are the database's now, and the 4 byte width has two of them, because the two
  databases that impose one do not agree on where it is. Both were bisected over the raw bit pattern
  of a double against a real server. Postgres accepts every double up to `3.4028235677973366e38` in a
  `real` and answers `out of range for type real` to the next one; MySQL 8.4 refuses everything past
  `3.4028234663852886e38`, the largest float32, which is 268435456 representable doubles lower, in
  strict mode and under the stock `sql_mode` alike. The gap is not academic: a `real` at full
  magnitude comes back over the text protocol as `3.4028235e+38`, which is inside Postgres's edge and
  outside the float32, so a schema bounded at the float32 refused a row the column had just handed
  back. An 8 byte float
  carries no magnitude bound, and states `integer: false` alongside, which is true of the column
  and is what keeps the _bounded_ widths from being read as integers: `isIntegerColumn` falls back to
  "declares both bounds" when the flag is absent, so without it a `real` schema would call `.int()`
  and refuse 1.5. On the unbounded widths the flag decides nothing, since there is no pair of bounds
  to fall back to. `numeric({ mode: 'number' })` keeps the safe-integer range, which is about
  what a JS number can carry rather than about the column.

  Measured against this repository's ground-truth stages, which insert every probe into a real
  Postgres. On the 1400 probes those stages carried before this release, DRZL's agreement with the
  database rose from 1007 to 1012 on the validator schemas and from 852 to 857 on the JSON Schema
  output. This release also adds the probe that would have caught the float32 mistake, the value a
  full-magnitude `real` returns, so the pool is 1440 probes now and the totals are not comparable
  across that line: DRZL agrees on 1048 of them against `drizzle-orm`'s 1013, is closer to the
  database on 35 and further on none. That last count, probes where DRZL disagrees with Postgres and
  the first-party module does not, stayed at 0 throughout.

  This puts DRZL deliberately looser than `drizzle-orm/{zod,valibot,arktype,typebox}` on six columns.
  Every one is waived in both parity passes with the measurement attached.

  ### Infinity and NaN are still refused, and that is not fixed

  Postgres stores and returns `Infinity`, `-Infinity` and `NaN` in `real` and `double precision`
  alike. No range admits any of them, and `z.number()` and `Type.Number()` refuse a non-finite number
  with no bound at all, so describing those columns honestly needs a union in every generator rather
  than a wider range. Filed, not fixed.

  One real consequence, stated because the first pass at this removed it silently: on 0.4x, valibot
  and arktype used to accept `Infinity` for these columns, because nothing bounded them. That is
  restored for every 8 byte float column, which now carries no bound again. For a 4 byte float it is
  not: the float4 magnitude bound excludes `Infinity`, so all four libraries refuse it there.

  ### The service and oRPC generators

  Both map a column through a short allowlist and fall to `unknown` for anything else, so a tuple
  column became `unknown` in the emitted TypeScript and `z.unknown()` in an oRPC router's input
  schema, which accepts anything at all including a `null` payload the insert will not survive. Both
  now emit the tuple: `[number, number]` in the service types, `z.tuple([z.number(), z.number()])`
  and the valibot equivalent in oRPC. ArkType keeps `unknown` there, measured rather than assumed:
  that generator emits its field values as quoted string-DSL fragments, and ArkType's string DSL has
  no tuple form.

## 1.14.0

### Minor Changes

- 5578e93: Count MySQL TEXT caps in bytes, and stop rejecting valid `varchar(n)` values in TypeBox and ArkType

  Two different measurements were both being got wrong, in opposite directions. Measured against a
  real MySQL 8 on utf8mb4 and a real Postgres, not reasoned about:

  - `varchar(10)` counts **characters** in both databases: ten thumbs-up characters are a valid row.
    TypeBox emitted `maxLength: 10` and ArkType `string <= 10`, both of which count UTF-16 code
    units, so both **refused a row the database accepts**. That is the direction that breaks working
    code. zod and valibot already counted code points.
  - MySQL's TEXT family counts **bytes**: `tinytext` takes 255 ascii characters and 63 thumbs-up
    ones (252 bytes), refusing 64 (256 bytes). The cap was carried as a character count, so a
    tinytext holding 64 emoji validated clean and MySQL refused the row. It is now a separate
    `maxBytes`, applied by encoding the string.

  On drizzle-orm 0.4x the TEXT caps were absent entirely: every member of the family shares the
  `MySqlText` class there, so only the SQL type tells a `tinytext` from a `longtext`.

  Both caps now sit on the field rather than the object, so the differential parity harness, which
  compares column by column, can still see them.

### Patch Changes

- fbc0881: Emit a batch duplicate finder, and stop reading a table-level `unique()` as the primary key

  `{ duplicateFinder: true }` on any of the four validation generators also emits
  `findDuplicate<Table>`: the rows in a batch that collide with an earlier row on a unique
  constraint.

  Uniqueness is the one constraint a per-row validator structurally cannot check, since it is a fact
  about the table rather than the row. What needs no database is whether a batch collides with
  itself, and that is the half a user can fix before sending anything. It matters for bulk inserts,
  where a thousand rows fail whole on one collision and the error names a constraint rather than a
  row.

  The finder follows SQL on null: a constraint is skipped for any row where one of its columns is
  null or absent, because NULL is not equal to NULL and a unique index permits repeats. Composite
  keys compare by JSON, so `[1, '2']` never collides with `['1', 2]`. The emitted function is plain
  TypeScript with no reference to any validation library, so all four generators emit the same one.

  Building it surfaced an analyzer bug it depended on. A table-level `unique('name').on(a, b)` keeps
  its columns directly on the builder and carries no `unique` flag, which is also true of a primary
  key builder, and the rule was "no flag means primary key". So the constraint was not merely
  lost: a table keyed on `id` reported a composite primary key on whatever the unique named, which
  is what the service and router generators build their lookups from. Builders are now told apart by
  `drizzle:entityKind`.

## 1.13.0

### Minor Changes

- 78aeca2: Give json columns the JSON value space, and stop losing SQLite's mode columns

  Every generator has a branch for `shape: { kind: 'json' }` that emits a real definition of what
  JSON can hold. Nothing ever set that shape outside the drizzle v1 path, so a plain `json()` column
  landed on `tsType: 'any'` and the branch never ran. The emitted validator was `z.any()`, which
  accepts `undefined`, `NaN`, `Infinity`, a bigint, a Date and a Buffer, none of which survive a
  round trip through a json column. It is now `z.json()`.

  SQLite spells a mode as a distinct class rather than as config, so `text({ mode: 'json' })` is a
  `SQLiteTextJson` and `blob({ mode: 'bigint' })` is a `SQLiteBigInt`. Neither matched any arm of
  the class-name map, so both came back `UNKNOWN`, which is wider still than `any`.

  Found by the untyped-column warning firing on a json column, which was correct.

- c29891a: Warn when a column gets a validator that accepts anything

  `tsType: 'unknown'` is the exact shape two real bugs took: `.array()` and `pgEnum` columns came
  back untyped on drizzle-orm 0.4x, every generator emitted a validator accepting any value, and
  nothing anywhere said so. The only way to find out was to read the generated file.

  `verify-packed.sh` now fails on it, which protects this repository and does nothing for a user
  whose schema uses a column type DRZL has not modelled. That is the case where it matters most,
  because their validators are silently open and nobody has told them.

  The analyzer now reports `DRZL_ANL_UNKNOWN_COLUMN` per column, and the CLI prints a summary after
  analysis, naming the column and its SQL type. It stays a warning: the rest of the schema still
  generates and the generated code is still useful.

  The condition is "the emitted validator will be wide", not "the type is unknown". A `json` column
  is also untyped and is not wide, since the generators emit the JSON value space for it. A
  `customType` is wide, and gets a hint pointing at `.$type<T>()` with `typedColumns`, which is the
  documented fix.

### Patch Changes

- dc13c47: Add a JSON Schema and OpenAPI generator, and fix two analyzer gaps it uncovered on drizzle-orm 0.4x

  `{ kind: 'json-schema' }` emits plain JSON Schema per table, with no runtime dependency at all.
  The other four generators each target one validation library, so the output only helps a
  TypeScript program that installs that library. JSON Schema is what OpenAPI documents, API
  gateways, form builders and validators in other languages already read, and nothing in the
  official Drizzle family emits it.

  `target` picks the dialect: `draft-2020-12` (default), `openapi-3.1`, or `openapi-3.0`. The last
  is genuinely different rather than older, spelling nullable as `nullable: true` and an exclusive
  bound as a boolean beside the bound. Since JSON Schema ignores unknown keywords rather than
  rejecting them, emitting the wrong dialect gives a document that validates and then accepts what
  the constraint exists to reject.

  Running the new generator through the real CLI surfaced two analyzer bugs affecting **every**
  generator on drizzle-orm 0.4x, the version the analyzer depends on:

  - **`.array()` columns came back `unknown`.** 0.4x wraps the column in a `PgArray` whose
    `baseColumn` is the element; v1 leaves the class alone and raises `dimensions`. Only the v1
    signal was read.
  - **`pgEnum` columns came back `unknown`, on both majors.** The class map had no arm for
    `PgEnumColumn` and `describeV1Column` does not read `dataType: 'string enum'` either. The
    emitted schemas were still correct, because every generator reads `enumValues` ahead of
    `tsType`, so this one was a gap in the analysis model rather than a validation hole.

  The array bug did produce schemas that accepted anything, in all five generators, with nothing
  reporting a problem. `verify-packed.sh` pins `drizzle-orm@1.0.0-rc.4`, so the whole verification
  ladder only ever ran on one major; it now runs a stage against 0.4x that fails on any column the
  analyzer cannot name. That stage found the enum gap the first time it ran.

## 1.12.0

### Minor Changes

- 0fbed6a: A materialized view gets a select schema and nothing else.

  `INSERT INTO mv ...` fails with `cannot change materialized view`, verified against Postgres, so
  `InsertuserStatsSchema` and `UpdateuserStatsSchema` described an operation the database will
  always refuse. They are no longer emitted, along with their type aliases.

  **If you import one of those, your build will now fail.** That is the point: the call it was
  enabling could never have worked, and a compile error is a better way to find that out than a
  runtime error from the database.

  An ordinary view keeps all three. Postgres accepts an `INSERT` into a simple auto-updatable view,
  and whether a given view qualifies depends on its query rather than on anything the schema file
  states, so refusing them all would take away something that works. That distinction was checked
  against Postgres rather than assumed: a plain `SELECT a, b FROM t` view accepts an insert, an
  aggregate view does not, and a materialized view does not.

  Detection is on Drizzle's own `PgMaterializedViewConfig` marker rather than on a name.

## 1.11.0

### Minor Changes

- 98c7cd9: `applyDefaults`: reproduce literal column defaults in the insert schema.

  Drizzle knows what a column defaults to. `drizzle-orm/zod` reproduces none of them, so a parsed
  insert is missing the values the database would have written.

  ```ts
  { kind: 'zod', path: 'src/validators/zod', applyDefaults: true }
  ```

  ```ts
  country: z.string().default("GB"),
  count: z.number().int().default(0),
  ```

  `InserttSchema.parse({ name: 'x' })` returns `{ name: 'x', country: 'GB', count: 0 }`. Verified
  against a real Postgres through PGlite: inserting only the column that has no default leaves the
  database filling in exactly those three values.

  Only **literal** defaults. `defaultNow()`, `defaultRandom()` and any `sql` default are evaluated by
  the database, and `$defaultFn` is called by Drizzle at insert time. Those are told apart by shape
  rather than by name: an SQL default carries `queryChunks`, a function default sets `defaultFn`.
  Both stay `.optional()`, because a schema guessing at either would produce a different value than
  the one actually stored.

  Insert only, and `.default()` replaces `.optional()` rather than stacking with it: `.optional()`
  wrapped around a default short-circuits on an absent key and returns undefined, leaving the default
  unreachable.

  Off by default, because it changes what parsing _returns_ rather than only what it accepts.

## 1.10.0

### Minor Changes

- 5d6b7a2: Relations v2, declared peer ranges, TypeBox measured against official, and row-level CHECKs.

  ### `defineRelations` produced no relations at all

  Drizzle v1 added a second way to declare relations and the analyzer only knew the first, so a
  schema using `defineRelations` came back with an empty relations array and the oRPC and service
  generators emitted no relation endpoints. Nothing failed; the output was simply missing.
  Confirmed against `@drzl/cli@4.8.0`, which returns `[]` for the schema this now reads.

  The v2 shape is better than v1 for one case in particular: a many-to-many states its join table
  through `through`, where v1 leaves it to a heuristic over tables whose columns are all foreign
  keys. So a join table carrying extra columns is now recognised rather than missed.

  ### Zod 4 output with no declared peer

  The emitted schemas use `z.uuid()` and `z.json()`, both Zod 4 only, and `@drzl/generator-zod`
  declared no peer dependency on zod whatsoever. A Zod 3 project got code that does not compile and
  nothing said why. All three now declare what they emit for: `zod >=4.0.0`, `valibot >=1.0.0`,
  `arktype >=2.0.0`, matching what `@drzl/generator-typebox` already did.

  ### TypeBox is now measured against the official module

  The parity gate could only cross-check the typebox output against DRZL's own generators, and the
  docs said that was unavoidable. It was not: `drizzle-orm/typebox` targets the newer `typebox`
  package and throws on import against the released one, but `drizzle-orm/typebox-legacy` is the
  same module built for `@sinclair/typebox`, which is what this generator emits for.

  Turning it on immediately found a divergence, in DRZL's favour: official emits
  `Type.String({ format: 'uuid' })`, and TypeBox **fails** a format it has no entry for rather than
  ignoring it, so that schema rejects every valid uuid in any project that has not populated
  `FormatRegistry` first. DRZL emits a pattern, which needs no setup.

  ### Row-level CHECK constraints

  `CHECK (start_date < end_date)` was skipped, because neither column alone can say whether it
  holds. It goes on the object schema instead:

  ```ts
  .refine((v) => v['startDate'] == null || v['endDate'] == null || v['startDate'] < v['endDate'],
    { message: 'date_order: startDate < endDate', path: ['startDate'] })
  ```

  Both sides are guarded for null, reproducing SQL, where a comparison involving NULL yields NULL and
  a CHECK passes on NULL. The error is reported against the left column so it has somewhere to land,
  and a constraint naming a column the mode does not carry is left out rather than compared against
  `undefined`.

  Verified against a real Postgres through PGlite: for a table with `CHECK (start_date < end_date)`
  and `CHECK (price <= max_price)`, the emitted schema and the database agree on all five probe rows.

## 1.9.0

### Minor Changes

- fadf2fb: Check generated schemas against Postgres itself, and validate the numeric format.

  Every check so far compared DRZL to `drizzle-orm`'s validators. Both can be wrong about the same
  column and neither is the authority, so `verify:packed` now runs the emitted schemas against a
  real Postgres through PGlite: 1287 probes, each an actual INSERT, with the database answering
  directly.

  DRZL agrees with Postgres on **920** of them to `drizzle-orm`'s **897**, and is never further from
  the database on a column where `drizzle-orm` is closer.

  ### What it found

  A `numeric`/`decimal` column is returned as a string, because a JS number cannot hold arbitrary
  precision. That left the schema a bare `z.string()`, which accepts `'hello'` for a numeric column.
  `drizzle-orm/zod` still does; Postgres rejects it. Numeric columns now carry the real grammar,
  which is broader than it looks: a sign, a leading `.`, exponents, `NaN`/`Infinity`, surrounding
  whitespace, and since Postgres 16 the underscore digit separators and `0x`/`0o`/`0b` literals, so
  `1_000` and `0xDEAD_beef` are valid. Not applied on SQLite, whose NUMERIC affinity stores whatever
  text it is given.

  ### What it stopped

  `date`, `timestamp`, `time`, `interval`, `inet`, `cidr` and `macaddr` were all attempted and all
  dropped, each caught turning away input Postgres accepts:

  | Type      | What the pattern would have refused                              |
  | --------- | ---------------------------------------------------------------- |
  | `date`    | `today`, `January 8, 1999`, `20200101`, `01/02/2020`, `infinity` |
  | `time`    | `allballs`, `12:00:00+02`                                        |
  | `macaddr` | `2020-01-01`, which Postgres pads into `20:20:00:01:00:01`       |
  | `inet`    | `10.1/16`, `::ffff:1.2.3.4`                                      |
  | `cidr`    | parses as `inet`, then additionally demands zero host bits       |

  Those keep a plain string. A check that refuses valid data is worse than no check, and without the
  database to ask, all seven looked equally shippable.

  ### The gate

  CI fails if a generated schema disagrees with Postgres where `drizzle-orm` agrees, which is what
  an over-strict check looks like. Verified to bite by removing underscore support from the numeric
  pattern: it fails and names `'1_000'`.

  Incidentally settled an earlier judgement call: DRZL types `bytea` as `Uint8Array` where official
  demands a `Buffer`, and Postgres accepts the `Uint8Array`. Official is the one refusing valid data
  there.

## 1.8.0

### Minor Changes

- 31d4a83: MySQL and SQLite parity, insert and update parity, and generated columns.

  The parity gate added last release covered Postgres select schemas. Extending it to three dialects
  and all three modes turned up **54 findings**, including two regressions from that same release.
  All are fixed and the gate now runs the full cross product.

  ### Insert schemas invited writes the database rejects

  The analyzer derived "generated" from `col.autoIncrement || col.isGenerated`, and
  **`col.isGenerated` is undefined on every Drizzle column of every dialect**, so the second half
  never fired at all. A `generatedAlwaysAs(...)` column and a `generatedAlwaysAsIdentity()` column
  both appeared in insert schemas, and an insert built from one is rejected by Postgres outright.

  The first half then over-fired in the other direction: a MySQL `autoIncrement` column was dropped
  from insert schemas entirely, when `AUTO_INCREMENT` supplies a value if you omit one rather than
  forbidding you from supplying your own. The same construct therefore behaved differently per
  dialect, since a Postgres `serial` was already merely optional.

  | Column                           | Before            | Now      |
  | -------------------------------- | ----------------- | -------- |
  | `generatedAlwaysAs(...)`         | present on insert | omitted  |
  | `generatedAlwaysAsIdentity()`    | present on insert | omitted  |
  | `generatedByDefaultAsIdentity()` | present           | optional |
  | MySQL `autoincrement()`          | omitted           | optional |

  ### Two regressions from the previous release

  Both were introduced by the v1 `dataType` mapper and are fixed here.

  - **MySQL `tinyint` and `mediumint` lost their bounds.** The mapper had no `int8` or `int24` case,
    so they fell to its bare-number arm, whose safe-integer bounds then _overrode_ the correct ones:
    a tinyint went from `+/-127` to `+/-9007199254740991` and stopped being an integer at all.
  - **MySQL `binary`/`varbinary` were treated as Postgres `bit`.** Both report `dataType: "string
binary"` and only the codec separates them, so every MySQL binary column rejected `''` and
    anything that was not a run of 0s and 1s at exactly the declared width.

  ### SQLite was skipped by the v1 path entirely

  SQLite columns carry a `dataType` but no `codec`, and the mapper gated on the codec. So the whole
  dialect stayed on class-name matching: `text({ mode: 'json' })` and the json blob modes emitted
  `z.any()`, `blob({ mode: 'buffer' })` emitted `z.unknown()` (which accepts `null` on a NOT NULL
  column), and `blob({ mode: 'bigint' })` lost its 64 bit range.

  ### MySQL widths that nothing else states

  `tinyint`, `mediumint`, `year` and the unsigned `serial` now carry their real ranges, and the text
  and blob families carry the cap the type itself implies, which is on no property of the column:

  | Column        | Now                                                 |
  | ------------- | --------------------------------------------------- |
  | `tinyint()`   | `-128 .. 127`                                       |
  | `mediumint()` | `-8388608 .. 8388607`                               |
  | `year()`      | `1901 .. 2155`                                      |
  | `serial()`    | `0 ..`, since it is unsigned                        |
  | `text()`      | `max(65535)`, `tinytext` 255, `longtext` 4294967295 |

  Gated on the dialect, because the codec names collide: Postgres `text` reports the codec `text`
  too and has no cap at all.

  ### Date columns accepted null

  `coerceDates` defaults to coercing on write, and that was `z.coerce.date()`, which is `new Date(v)`
  on anything. `new Date(null)` is the epoch and `new Date(true)` is one millisecond past it, so a
  NOT NULL timestamp column accepted `null`, `true` and `[1, 2]`, each silently becoming a real date.
  Coercion is now limited to strings and numbers, which is what the option was for.

  ### TypeBox cannot back an oRPC router, and now says so

  oRPC types `.input()`/`.output()` as a [Standard Schema](https://standardschema.dev). Neither
  `@sinclair/typebox` nor the newer `typebox` package implements it, while zod, valibot and arktype
  all do, so `validation.library` on an `orpc` generator does not accept `typebox` and the docs
  explain why. The standalone typebox generator is unaffected.

  While confirming that, the oRPC generator's library handling moved from chains of ternaries to a
  per-library table. The chains ended in `... : valibot`, so any library they did not recognise
  would have silently emitted valibot code rather than failing.

  ### `customType` columns keep their type

  A `customType` column has nothing checkable at runtime, and guessing from `getSQLType()` would be
  wrong: that reports the _database_ type, and `fromDriver` may map it to anything, so a
  `numeric(12,2)` custom column can hand back a number where a plain numeric hands back a string.

  It stays `z.unknown()`, and `typedJson` now recovers the declared type the same way it does for
  json, by referencing Drizzle's own inference:

  ```ts
  balance: z.custom<(typeof accounts.$inferSelect)['balance']>(),
  ```

  `drizzle-orm/zod` emits `z.any()` for these, losing both the type and the narrowing that `unknown`
  forces at the call site.

  ### The gate

  `verify:packed` now measures three dialects times three modes times each library, 15 combinations
  over 82 columns, and cross-checks DRZL's four generators against each other. Deliberate
  divergences are listed with their reasons and everything else fails the build.

## 1.7.0

### Minor Changes

- eeafa5c: Array and structured columns, and a measured parity gate against the official validators.

  A differential harness now generates schemas for a 39 column Postgres table with DRZL and with
  `drizzle-orm/{zod,valibot,arktype}`, then pushes the same pool of values through both, column by
  column. It found DRZL weaker on **15 of 39 columns**. All 15 are fixed, and the harness runs in
  CI as part of `verify:packed` so a new divergence fails the build rather than being noticed later.

  ### Columns whose schema rejected every row
  - **Arrays were collapsed to their element.** Drizzle gives an array no class of its own:
    `text().array()` is still a `PgText`, separated from a scalar only by `dimensions`. Reading the
    class alone produced `z.string()`, which rejected `['a']` and accepted `'a'`.
  - **`point`, `line` and `geometry` were mapped to strings.** They arrive as `[number, number]`.
  - **`serial` was lower-bounded at 1.** Postgres serial is an ordinary integer column that defaults
    from a sequence; the sequence starts at 1, the column does not, and inserting `0` or a negative
    is how backfills and sentinel rows get written.
  - **ArkType output containing a binary column could not be imported at all.** `'Uint8Array'` is
    not an ArkType keyword, so the emitted module threw `'Uint8Array' is unresolvable` at import and
    took its importer with it. The keyword is `TypedArray.Uint8`.

  ### Columns whose schema accepted anything

  `bytea`, `bit` and `vector` emitted `z.unknown()`, which accepts `null` on a NOT NULL column.
  `json` and `jsonb` emitted `z.any()`, which accepts `undefined`, `NaN`, `Infinity`, bigints, Dates
  and Buffers, none of which survive the round trip. `real`, `double precision` and
  `numeric({ mode: 'number' })` were unbounded.

  | Column                      | Before        | Now                                     |
  | --------------------------- | ------------- | --------------------------------------- |
  | `text().array()`            | `z.string()`  | `z.array(z.string())`                   |
  | `point()`                   | `z.string()`  | `z.tuple([z.number(), z.number()])`     |
  | `vector({ dimensions: 3 })` | `z.unknown()` | `z.array(z.number()).length(3)`         |
  | `bit({ dimensions: 3 })`    | `z.unknown()` | `z.string().regex(/^[01]*$/).length(3)` |
  | `bytea()`                   | `z.unknown()` | `z.instanceof(Uint8Array)`              |
  | `jsonb()`                   | `z.any()`     | `z.json()`                              |
  | `real()`                    | `z.number()`  | `z.number().gte(-8388608).lte(8388607)` |
  | `serial()`                  | `.gte(1)`     | `.gte(-2147483648)`                     |

  All four generators handle all of it, and the harness also checks the four against each other, so
  `bytea` validates identically whichever validator you pick.

  ### Two bugs found only by running the output
  - **Every ArkType `integer()` column accepted `1.5`.** The generator preferred the range on the
    theory that an integer range implied integrality. ArkType parses
    `-2147483648 <= number.integer <= 2147483647` perfectly well and rejects the fraction.
  - **`v.tuple` ignores extra items**, so a valibot `point` accepted `[1, 2, 3]`. `v.strictTuple`
    holds the arity. `drizzle-orm/valibot` uses the plain form and accepts the third element.

  ### Reading the type from Drizzle rather than guessing at it

  Drizzle v1 stamps every column with a `dataType` of the form `"number int32"`, `"object buffer"`,
  `"array point"`, plus a `codec` naming the SQL side. The analyzer now reads those. It used to
  match on the constructor name against a list running to dozens of entries per dialect, with a
  regex fallback that guessed from the name when it missed, which is how `PgBinaryVector` came out
  as a vector when it is a bit string. The class-name path is still there for Drizzle 0.4x, which
  carries no `codec`.

  `Column` gains `arrayDimensions`, `shape`, and `integer`. That last one exists because the
  generators each inferred "is an integer" from "declares both bounds", which was true only while
  integers were the only bounded type: bounding `real` made every float schema reject `1.5` until
  the flag replaced the inference.

  ### Where DRZL deliberately differs
  - `bytea` accepts any `Uint8Array` where official demands a `Buffer`. A Buffer is a Uint8Array, so
    nothing official accepts is turned away, and the wider check needs no `@types/node`, works in a
    runtime with no `Buffer`, and makes a Postgres `bytea` and a SQLite `blob` behave the same.
  - valibot json rejects `Infinity` and class instances, which the official one accepts.
  - ArkType `bigint` carries no range. Its comparison operators take numeric literals, so a 64 bit
    bound cannot be written in the string DSL this generator emits; official states it with a narrow
    predicate built through the builder API.

  Each is listed in the harness with its reason, so it stays a decision rather than drift.

## 1.6.0

### Minor Changes

- 6d6857f: Generated schemas now enforce what the column actually declares. They did not, so a 300
  character value in a `varchar(255)` and a `smallint` of 40000 both passed validation and failed
  at the database.

  Every target below was measured from `drizzle-orm/zod` at 1.0.0-rc.4 by building the schema and
  reading its checks, not guessed:

  | column                    | before             | now                                                     |
  | ------------------------- | ------------------ | ------------------------------------------------------- |
  | `varchar(255)`            | `z.string()`       | `z.string().max(255)`                                   |
  | `uuid()`                  | `z.string()`       | `z.uuid()`                                              |
  | `smallint()`              | `z.number().int()` | `.int().gte(-32768).lte(32767)`                         |
  | `integer()`               | `z.number().int()` | `.int().gte(-2147483648).lte(2147483647)`               |
  | `bigint({mode:'number'})` | `z.bigint()`       | `.int().gte(-9007199254740991).lte(9007199254740991)`   |
  | `bigint({mode:'bigint'})` | `z.bigint()`       | `.gte(-9223372036854775808n).lte(9223372036854775807n)` |

  The bigint row was not merely imprecise, it was wrong: `{ mode: 'number' }` yields a JS number, so
  a schema demanding a bigint rejected every valid row.

  Valibot and ArkType get the same constraints in their own idiom, `v.pipe(v.string(),
v.maxLength(255))` and `string <= 255`. Every ArkType form was executed against arktype itself,
  accepting a valid value and rejecting an invalid one, because an expression it cannot parse
  throws on import.

  ### Two dead switch cases in the analyzer

  `case 'PgUuid'` and `case 'PgBigInt'` never matched anything. Drizzle spells them `PgUUID`,
  `PgBigInt53` and `PgBigInt64`, so both fell through to a case-insensitive regex arm and came back
  as plain `TEXT` and `bigint`. That is why uuid lost its format and why bigint ignored its mode.

  ### New on `Column`

  `maxLength`, `min`, `max` and `format`. `dbType` is unchanged, since consumers switch on it.
  Bounds are decimal strings because a 64 bit bound is not representable as a JS number:
  `9223372036854775807` rounds the moment it becomes one, so a numeric field would emit a bound
  that is quietly wrong.

  `@drzl/generator-orpc` also drops its `zod` dependency. It never imported it; the only occurrence
  was a template literal emitted into generated code, so it was forcing zod on Valibot and ArkType
  users for nothing.

- 6d6857f: **The analyzer no longer reports an unknown dialect as SQLite.** It did, with no diagnostic at
  all. Unrecognised columns returned `dbType: 'UNKNOWN'`, the `/At$/` heuristic then rewrote
  `createdAt` to `INTEGER`, and that fabricated INTEGER satisfied a "does anything look like a
  SQLite storage class" fallback. Verified before the fix:

      { "dialect": "sqlite", "issues": 0, "cols": ["id=UNKNOWN", "createdAt=INTEGER"] }

  Detection is keyed off `Symbol.for('drizzle:entityKind')` now, the static Drizzle stamps on every
  column class and uses internally for this. `constructor.name` remains only as a fallback, because
  it does not survive minification: a bundled schema presents its columns as `a`, `b`, `c`.

  `mssql` and `cockroach` are recognised, both added in Drizzle v1. Where nothing matches the
  result is `unknown` plus a `DRZL_ANL_DIALECT` warning, rather than a confident wrong answer.

  **Tables can now be filtered**, with top-level `include` and `exclude`:

  ```ts
  export default defineConfig({
    schema: 'src/db/schema.ts',
    exclude: ['session', 'account', 'verification', '__drizzle_*'],
    generators: [{ kind: 'orpc' }],
  });
  ```

  There was no way to say this, and every generator loops over every table it finds, so DRZL
  emitted unauthenticated CRUD over whatever shared the schema file. For a migrations table that is
  noise. For an auth table it is a leak: Better Auth puts `user`, `session`, `account` and
  `verification` alongside your own, and `account` holds `accessToken`, `refreshToken`, `idToken`
  and `password`.

  Matching is anchored, on the database table name, with `*` as the only metacharacter, so
  `exclude: ['user']` does not also drop `users`. `exclude` wins over `include`.

  Deliberately explicit rather than detecting any particular library. Better Auth's model names are
  all overridable, so a built-in list would miss a renamed table and, worse, silently skip an
  ordinary table called `user`, which is usually the application's own primary entity.

### Patch Changes

- c90fd42: **Generated Zod schemas now enforce CHECK constraints. No official Drizzle validator does.**

  Verified against `drizzle-orm/zod` at 1.0.0-rc.4: a table declaring
  `check('age_adult', sql`${t.age} >= 18`)` produces an insert schema that accepts `{ age: 5 }`.
  The constraint is right there in the schema, the database will reject the row, and the validator
  says nothing. Same for valibot, arktype and typebox.

  DRZL emits:

  ```ts
  age: z.number().int().gte(-2147483648).lte(2147483647)
    .refine((v) => v >= 18, { message: "age_adult: age >= 18" }),
  ```

  `BETWEEN 0 AND 100` becomes two refinements. The constraint name is in the message, so a failure
  points at the thing in the schema that caused it.

  ### It refuses more than it accepts, on purpose

  Only a comparison naming one column against one literal is translated. A schema that quietly
  enforces a _guess_ at your constraint is worse than one enforcing nothing, because it rejects
  rows the database would have accepted. Skipped, not guessed: comparisons between two columns
  (`start_date < end_date`, a statement about the row rather than a field), compound predicates,
  function calls, and regex matches, whose `~` in Postgres is POSIX ERE and not JavaScript's
  dialect.

  ### Two pieces of SQL semantics that a naive version gets wrong

  **A CHECK passes on TRUE or NULL.** So `CHECK (score >= 0)` on a nullable column accepts NULL.
  The refinement is applied to the inner type and `.nullable()` wraps it, which reproduces that
  exactly rather than being stricter than the database.

  **The bound has to survive.** `sql`${t.age} >= ${MIN}`` used to render as `age >= ?`, because
  `renderSql` mapped an interpolated value to `?`. Drizzle puts a primitive into the chunk list as
  itself rather than wrapping it, so the value was there all along and was being discarded. Any
  refinement built from that expression would have been built from a hole. Fixed in the analyzer,
  which also makes `Table.checks[].expression` correct for anything else reading it.

  Valibot and ArkType keep their current output; the parser lives in `@drzl/validation-core` as
  `parseCheck`, so they can adopt it without reimplementing it.

## 1.5.2

### Patch Changes

- 4021e52: Dependencies updated to their latest stable releases.

  **Breaking for `@drzl/cli`: Node 22 or newer is now required.** It declared `>=18.17.0`, which had
  become untrue: chalk 6 requires `>=22` and chokidar 5 requires `>=20.19`, so installing on Node 18
  produced a package whose own dependencies could not run. The other packages keep the lower floor,
  since none of them pull those in and raising it would exclude consumers for no reason.

  Runtime dependencies: chokidar 4 to 5 (now ESM only), chalk 5 to 6, ora 8 to 9, commander 14 to
  15, zod 4.1 to 4.4, jiti 2.5 to 2.7.

  Tooling: vitest 3 to 4, eslint 9 to 10, typescript-eslint 8.42 to 8.65, tsup, prettier,
  @changesets/cli, @types/node, sharp. GitHub Actions bumped to checkout v7, setup-node v7,
  configure-pages v6, deploy-pages v5, upload-pages-artifact v5.

  ESLint 10 no longer supports `/* eslint-env */`, and it surfaced a `.eslintrc.cjs` and
  `.eslintignore` that had been dead since the flat config was added: ESLint was reading
  `eslint.config.js` and linting the stale `.eslintrc.cjs` as an ordinary source file. Both are
  removed, `--ext .ts` is dropped from the lint script since flat config does not accept it, and the
  flat config is renamed to `eslint.config.mjs` so Node stops reparsing it.

  **TypeScript stays on 5.9.** 7.0 is the current `latest`, but it is the native rewrite: it exposes
  no `main`, publishes its API under `./unstable/*` subpaths, and `ts.ModuleKind` is simply absent,
  so the compiler-API assertions in this repo do not resolve. 6.0 fails too, in tsup's `--dts` step,
  which errors on a deprecated `baseUrl` it sets itself and cannot resolve Node's types. Neither is
  a defect in this repo and neither is fixable here, so the bump waits for tsup to support them.

## 1.5.1

### Patch Changes

- 114b91d: **`drzl watch` never regenerated.** It has been inert since the chokidar v4 upgrade: it did one
  build on startup and then sat there, no matter how many times the schema was saved.

  Chokidar removed glob support in v4 (September 2024). The watcher was handed
  `<schema dir>/**/*.{ts,tsx,js}` and, in v4, that is a literal path, so it watched a directory
  called `**` which does not exist. No event ever fired. The startup build is what made this look
  like it worked: run `drzl watch`, see files appear, assume the watcher is live.

  Watch targets are the schema's directory now, which chokidar recurses into by itself, and the
  extension filtering the glob used to do happens on the event instead, so an unrelated file next
  to the schema does not trigger a rebuild.

  Marked breaking because a project relying on `watch` has been silently running against stale
  output, and the command now genuinely reruns.

  ### Also, in the analyzer

  Analyzing the same path twice returned the first parse. The schema is loaded through jiti, which
  delegates to `require` and keeps a process-global module cache, so re-analysis in a long-lived
  process never saw the file as it now is. Constructing a fresh analyzer per run did not help; the
  cache is not the instance's. It passes `moduleCache: false` now.

  This has no effect on a one-shot `generate`, which analyzes once and exits. It matters for
  `watch`, and it would have made the fix above produce confidently stale output rather than no
  output at all, which is worse.

## 1.5.0

### Minor Changes

- b0543a4: **Breaking:** insert schemas now contain the primary key when the database does not supply one.
  They omitted it unconditionally, so for a natural or non-generated key the schema could not
  express a valid insert: the required column was simply absent, with no way to provide it.

  `isGeneratedColumn` answered `c.isGenerated || primaryKeyColumns.includes(c.name)`, dropping
  every primary key whether or not the database generated it. Being a key says nothing about who
  supplies the value. The question is whether the database provides one, which `isGenerated`
  answers for columns that cannot be written and `hasDefault` for columns that need not be.

  ### What changes

  | column                                                       | before  | after                 |
  | ------------------------------------------------------------ | ------- | --------------------- |
  | `serial('id').primaryKey()`, pg                              | omitted | present, **optional** |
  | `integer('id').primaryKey().generatedAlwaysAsIdentity()`, pg | omitted | present, **optional** |
  | `integer('id').primaryKey()`, pg                             | omitted | present, **required** |
  | `text('slug').primaryKey()`                                  | omitted | present, **required** |
  | `integer('id').primaryKey()`, sqlite                         | omitted | present, **optional** |
  | `int('id').primaryKey().autoincrement()`, mysql              | omitted | omitted               |

  An auto-generated key stays absent, since it cannot be written. A defaulted key is present and
  optional, so it may be supplied or left out; previously neither was possible. A key the caller
  has to supply is present and required, which is what makes the insert expressible at all.

  This can fail a build that regenerates, and that is the point: those call sites were building
  inserts with no primary key, which the database would have rejected at runtime. Postgres does
  not generate `integer('id').primaryKey()`; only `serial` and identity columns are generated.

  ### The analyzer half

  `hasDefault` was computed from `col.default` and `col.config.default`, neither of which Drizzle
  populates. It now reads `col.hasDefault`, which Drizzle does set, plus `defaultFn` for runtime
  defaults. Without this the two halves of the table above are indistinguishable: every Postgres
  `serial`, every identity column and every SQLite rowid alias reported `hasDefault: false`,
  exactly like a plain `integer('id').primaryKey()`.

  That fix also reaches ordinary columns: any column whose default came from `.default()` or
  `.$defaultFn()` was previously reported as having none, so it was emitted as required in insert
  schemas rather than optional.

  `@drzl/generator-orpc` already filtered on `isGenerated` alone for its inline schemas, so its
  output was correct and is unchanged apart from the improved `hasDefault` signal. The standalone
  validation generators and the shared schemas disagreed with it until now.

## 1.4.0

### Minor Changes

- 53a72d2: Foreign keys, relations, indexes, composite primary keys and check constraints are now actually
  detected. Every one of them silently came back empty before, on current stable Drizzle.

  `analyze --relations` and `includeRelations` are documented features that returned `relations: []`
  for every schema, and `Column.references` was always `undefined`. Four independent causes:
  - **Foreign keys were read from `col.references`**, which does not exist on a Drizzle column.
    The real data lives per dialect under `drizzle:PgInlineForeignKeys`,
    `drizzle:MySqlInlineForeignKeys` and `drizzle:SQLiteInlineForeignKeys`, none of which the
    analyzer referenced.
  - **The table's extra-config callback was invoked with the table** where Drizzle passes its
    `ExtraConfigColumns`. That throws, and the throw sat under a bare `catch {}`, so every index,
    unique index, composite primary key, check constraint and table-level foreign key was
    discarded without a word.
  - **`relations()` was read as `val.config.relations`.** `config` is a function, so the expression
    was always `undefined` and the branch never executed.
  - **Enums were only collected when relations were requested**, so a caller that just wanted
    tables got none.

  New in the analysis:
  - `Table.foreignKeys`, including composite keys. Single-column keys are also mirrored onto
    `Column.references`.
  - Relations derived from foreign keys in both directions, `one` from the child and `many` from
    the parent, deduplicated against anything `relations()` already declared.
  - Many-to-many inference through a join table, reported as `kind: 'manyToMany'` with `via`. Only
    tables whose every column participates in a foreign key qualify, so a table carrying its own
    data is never mistaken for plumbing.
  - Check constraint expressions render as readable SQL instead of `[object Object]`.

  Column names in foreign keys, indexes and keys are TypeScript property names, matching
  `Column.name`, rather than the database names Drizzle reports internally. Postgres reports
  `no action` for a referential action where MySQL and SQLite report nothing; since that is the
  default, it is normalised away so the same schema analyses identically across dialects.

  A table whose extra-config callback throws now records a `DRZL_ANL_EXTRACONFIG` issue instead of
  losing its constraints silently, and an unreadable `relations()` records `DRZL_ANL_RELATIONS`.

  Heuristic name-based relations, still off by default, now only fire for columns that carry no
  real foreign key, so a properly constrained schema is never second-guessed.

  Tested against real drizzle-orm rather than stand-in classes. The existing suites build fake
  `PgInteger`-style classes, which cannot reproduce any of this and were green throughout.

## 1.3.0

### Minor Changes

- 549ee51: Type `numeric` and `decimal` columns as strings, matching what Drizzle returns.

  Generated validators previously typed them as numbers, so a select schema
  rejected every row the database returned ("expected number, received string"),
  and an insert schema rejected the string the driver wants while accepting a
  number it does not.

  `bigint({ mode: 'number' })` is now read as a number rather than a bigint, and
  `real`/`doublePrecision` are separated from `numeric` since those really are
  JS numbers.

  If you were working around the old behaviour by coercing numeric values, that
  workaround should be removed.

## 1.2.0

### Minor Changes

- c48d79a: sponsor initiatives

## 1.1.0

### Minor Changes

- 2ca4b77: Fix ArkType generator emitting double-wrapped enum strings; pgEnum unions now render with JSON-escaped literals so `drzl generate` succeeds even when

## 1.0.0

### Major Changes

- 5da6f6b: support MySQL, SingleStore, and Gel; expand Postgres/SQLite; add tests (fixes #13)

## 0.3.0

## 0.2.0

## 0.1.0

## 0.0.3

## 0.0.2

## 0.0.1
