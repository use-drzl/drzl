import { fileWriter } from '@drzl/validation-core';
import type { Analysis, Table, Column } from '@drzl/analyzer';
import type {
  CardinalityCheck,
  ColumnCheck,
  ColumnSet,
  ResolvedAffix,
  LengthCheck,
  RowCheck,
  ValidationRenderer,
  ValidationGenerateOptions,
} from '@drzl/validation-core';
import type { NestedMode, NestedNode } from '@drzl/validation-core';
import type { BrandPlan } from '@drzl/validation-core';
import {
  buildBrandPlan,
  buildNestedPlan,
  nestedArmNotes,
  nestedNodeColumns,
  nestedSchemaName,
  nestedTypeName,
  resolveNestedDepth,
  COERCIBLE_DATE_STRING,
  COLUMN_FORMATS,
  applyWirePolicy,
  canonicalMembers,
  canonicalNumericText,
  comparisonWire,
  describeSet,
  insertColumns,
  isIntegerColumn,
  lengthCheckLabel,
  lengthMeasure,
  codePointCompare,
  measureCompare,
  needsNumericCanon,
  nonFiniteAccepted,
  nonFiniteRefused,
  NUMERIC_CANON_NAME,
  NUMERIC_CANON_SOURCE,
  parseCheck,
  parsesToADate,
  renderDuplicateFinder,
  updateColumns,
  selectColumns,
  formatCode,
  moduleFileName,
  moduleSpecifier,
  resolveAffix,
  schemaName,
  typeName,
  wireNumberLiteral,
} from '@drzl/validation-core';

type Mode = 'insert' | 'update' | 'select';

/**
 * Suffix appended to the Drizzle export name for every emitted file. The barrel derives
 * its import specifiers from whatever value wins here, so overriding it with `fileSuffix`
 * renames the files and the exports together.
 */
const DEFAULT_FILE_SUFFIX = '.arktype.ts';

function atDateType(
  mode: Mode,
  coerceDates: NonNullable<ValidationGenerateOptions['coerceDates']>
): string {
  if (coerceDates === 'none') return 'Date';
  // Not a bare `string`. `new Date` reads a bare number as a year or as month.day, so `'12.5'`,
  // `'0101'` and `'010'` all passed here and Postgres refuses all three. ArkType states the
  // narrowing as a regex literal in its DSL, the same way a column format is stated; see
  // `COERCIBLE_DATE_STRING` for what was measured and why.
  //
  // The regex is only half of it, and the other half cannot be written here: this is the gate on
  // the *shape* of the string, and what the string turns into is a question about the result of
  // `new Date`, which no DSL string can ask. That half is `atDateNarrow`.
  //
  // `number` is the epoch branch `coerceDates` documents beside the string and that only the zod
  // generator ever had, so `Date.now()` went into a zod schema and bounced off this one. It carries
  // no pattern because a number has no notation to be wrong about, and it needs no branch of its
  // own in the narrow: `atDateNarrow` asks one question of both.
  //
  // Three branches, and the union defect recorded on `atNumberPlan` does not reach them. That one
  // is the discriminator failing to match `NaN` specifically, so the rule is that any number of
  // branches is safe with no `NaN` among them, and there is none here. A nullable date column now
  // emits four, `(Date | number | /.../ | null)`, and it was run rather than assumed: null, a
  // `Date`, an epoch and `'2020-01-01'` are all accepted, and `NaN`, `Infinity` and `'hello'` are
  // not.
  const coercible = `Date | number | /${COERCIBLE_DATE_STRING}/`;
  if (coerceDates === 'all') return coercible;
  // 'input'
  return mode === 'select' ? 'Date' : coercible;
}

/**
 * Tighten a numeric range with any CHECK constraints naming this column.
 *
 * ArkType states bounds inside its type expression rather than by chaining, so a check folds
 * into the range instead of becoming a separate assertion: `smallint` with
 * `CHECK (age >= 18)` becomes `18 <= number <= 32767`. That is strictly better than two
 * separate statements, and it is the only form ArkType can express here.
 *
 * `>` and `<` are exclusive, which ArkType spells the same way, so they are kept as given.
 * Equality and inequality are not bounds and are handled separately.
 */
function atNarrowRange(
  c: Column,
  checks: ColumnCheck[]
): { lower?: Bound; upper?: Bound; equals?: string } {
  let lower: Bound | undefined = c.min !== undefined ? { op: '>=', value: c.min } : undefined;
  let upper: Bound | undefined = c.max !== undefined ? { op: '<=', value: c.max } : undefined;
  let equals: string | undefined;

  for (const k of checks.filter((x) => x.column === c.name && x.kind === 'number')) {
    if (k.operator === '>=' || k.operator === '>') lower = { op: k.operator, value: k.value };
    else if (k.operator === '<=' || k.operator === '<') upper = { op: k.operator, value: k.value };
    else if (k.operator === '=') equals = k.value;
  }
  return { lower, upper, equals };
}

/** One end of a range, kept as operator and value because the two ends render differently. */
type Bound = { op: '>=' | '>' | '<=' | '<'; value: string };

/** The flip of each comparison, for moving a bound from the left of the type to its right. */
const MIRROR = { '>=': '<=', '>': '<', '<=': '>=', '<': '>' } as const;

/**
 * A range around a type, in the only forms ArkType parses.
 *
 * A bound may sit on the left only when the other end is on the right: `0 < number` is a parse
 * error, "Left bounds are only valid when paired with right bounds". A lone bound therefore has
 * to be mirrored onto the right, as `number > 0`. Every numeric column but the integers has no
 * declared width, so this is the shape a CHECK on a `numeric` or `double precision` column takes,
 * and it used to emit a module that threw the moment anything imported it.
 */
function atRange(num: string, lower?: Bound, upper?: Bound): string {
  if (lower && upper) return `${lower.value} ${MIRROR[lower.op]} ${num} ${upper.op} ${upper.value}`;
  const only = lower ?? upper;
  return only ? `${num} ${only.op} ${only.value}` : num;
}

/**
 * How a number column that stores a non-finite double is spelled, decided in one place.
 *
 * Both the type expression and the narrow ask this, because they are two halves of one answer and
 * they are exactly the pair this file has already had drift apart: a DSL that dropped its range
 * while the narrow declined to state one is a column with no bound at all, and nothing would say
 * so.
 *
 * The emitted module has to mean the same thing on arktype 2 and arktype 3, and the two disagree
 * about bare numbers. Measured on both, and asserted in this package's non-finite spec, which runs
 * against each:
 *
 *                                       arktype 2            arktype 3
 *   `number` alone                      takes both infinities  refuses both infinities
 *   `(range) | number.NaN`              takes NaN              takes NaN
 *   `(range) | number.NaN | ...`        REFUSES NaN            takes NaN
 *   `number | number.NaN | number.Infinity | number.NegativeInfinity`   takes all three on both
 *
 * The third line is an arktype 2 defect rather than a rule: `.json` on that type still lists the
 * NaN branch, so the type reports a member it then rejects, and the union's discriminator is what
 * drops it. arktype 2.2.9 changed how a union admits NaN, and arktype 3 does not have the defect.
 *
 * So the infinities are named wherever the column stores them, bounded or not, since arktype 3's
 * `number` no longer takes them on its own; unbounded, arktype 2 folds them back into `number` and
 * the four-branch union is correct on both. A bounded column that admits NaN *and* the infinities
 * keeps its range in a `.narrow`, the escape hatch the character caps and the bigint range already
 * use, because arktype 2 cannot hold that union with a range in front of it.
 *
 * A bound the DSL cannot spell goes to the narrow as well. arktype 3 reads a numeric literal only in
 * the shortest form JavaScript prints it, and arktype 2 never read exponent notation, so the float32
 * edge of a `real`, a 39-digit integer, threw at import on arktype 3 and took the module with it.
 */
function atNumberPlan(
  c: Column,
  checks: ColumnCheck[]
): { kind: 'plain' } | { kind: 'union'; branches: string[] } | { kind: 'narrowed'; branches: string[] } {
  const { nan, infinity } = nonFiniteAccepted(c);
  const { lower, upper, equals } = atNarrowRange(c, checks);
  // An equality pins the column to one value and supersedes every other constraint, this included.
  if (equals !== undefined) return { kind: 'plain' };
  const branches = [
    ...(nan ? ['number.NaN'] : []),
    ...(infinity
      ? ['number.Infinity', 'number.NegativeInfinity']
      : unstatedInfinities(c, lower, upper)),
  ];
  if ([lower, upper].some((b) => b && !dslNumber(b.value))) return { kind: 'narrowed', branches };
  if (!branches.length) return { kind: 'plain' };
  const bounded = !!(lower || upper);
  return bounded && nan && branches.length > 1
    ? { kind: 'narrowed', branches }
    : { kind: 'union', branches };
}

/**
 * The infinities a float column the analyzer said nothing about has always accepted.
 *
 * An unstated column is left as the library renders it, and arktype 2's bare `number` took both
 * infinities, wherever a bound did not refuse one: `number > 0` takes `Infinity`. arktype 3's
 * refuses both, so the same text would refuse values the shipped schemas accepted, and SQLite, the
 * dialect that leaves a `real` unstated, stores both and hands them back. Naming them keeps one
 * meaning on both majors. An integer column refuses both on both, and a refused flag means refuse.
 */
function unstatedInfinities(c: Column, lower?: Bound, upper?: Bound): string[] {
  if (c.tsType !== 'number' || c.shape || isIntegerColumn(c)) return [];
  if (nonFiniteRefused(c).infinity) return [];
  return [...(upper ? [] : ['number.Infinity']), ...(lower ? [] : ['number.NegativeInfinity'])];
}

/**
 * Whether arktype 2 and arktype 3 both read `value` as a numeric literal in the DSL: the shortest
 * decimal form JavaScript prints, with no exponent. `9007199254740993` is not one, since it prints
 * as `9007199254740992`, and neither is `1e10` or `0.10`.
 */
function dslNumber(value: string): boolean {
  return /^-?\d+(\.\d+)?$/.test(value) && String(Number(value)) === value;
}

/**
 * A column whose value is structured rather than scalar, in ArkType's string DSL.
 *
 * Every form here was checked against ArkType itself, since an expression it cannot parse throws
 * at import and takes the whole module with it. The tuple types are the reason for
 * `number[] == n` rather than a literal `[number, number]`: ArkType does accept a real tuple, but
 * only written as a nested array in the definition object, and this generator emits a string per
 * field. Both reject a wrong-length array; the tuple form would additionally give a static type
 * of `[number, number]` instead of `number[]`.
 */
function atShapeType(c: Column): string | undefined {
  const s = c.shape;
  if (!s) return undefined;
  switch (s.kind) {
    case 'json':
      // Flat rather than recursive, matching what `drizzle-orm/arktype` builds. `object` covers
      // both arrays and records, so nesting needs no separate arm.
      return 'number | object | string | boolean | null';
    case 'custom':
      // See the valibot generator: a custom column carries nothing checkable at runtime.
      return 'unknown';
    case 'buffer':
      return 'TypedArray.Uint8';
    case 'tuple':
      return `number[] == ${s.length}`;
    case 'numberVector':
      return s.length ? `number[] == ${s.length}` : 'number[]';
    case 'bitstring':
      // `== n` for a Postgres `bit(n)`, `<= n` for a Cockroach `varbit(n)`.
      if (!s.length) return '/^[01]*$/';
      return `/^[01]*$/ & string ${s.exact ? '==' : '<='} ${s.length}`;
    case 'byteString':
      // See the zod generator: a MySQL/SingleStore binary column takes any bytes at all and hands
      // them back as a string, so no pattern belongs here. The declared width is a code-point
      // ceiling out and a byte budget in, and `string <= n` is a third measurement that agrees
      // with neither, so the cap goes to `atCapNarrows` where an exact count can be written.
      return 'string';
    case 'numberObject':
      // The one shape with no string form at all: `type({ p: '{ x: number, y: number }' })` throws
      // `'{' is unresolvable`, measured. It is emitted as a Type instance instead, by
      // `atNumberObjectField`, which is why this returns nothing rather than an approximation.
      // Answering `unknown` here would be the same loosening this generator already refuses for a
      // tuple: it accepts a string, an array and null on a NOT NULL column.
      return undefined;
  }
}

function atTypeForColumn(
  c: Column,
  mode: Mode,
  coerceDates: NonNullable<ValidationGenerateOptions['coerceDates']>,
  checks: ColumnCheck[] = [],
  sets: ColumnSet[] = []
): string {
  const shaped = atShapeType(c);
  if (shaped) return shaped;
  // `CHECK (status IN ('a', 'b'))` is a literal union, which is exactly how ArkType states a set.
  //
  // A number-kind member is spelled in the column's wire type: `'1 | 2'` on a
  // `bigint({ mode: 'bigint' })` column refused every `1n` the driver returns, so the select
  // schema rejected every row. The DSL does parse bigint literals, measured on the installed
  // arktype: `type('1n | 2n')` takes `1n` and refuses `3n` and the number `1`, and
  // `type('9223372036854775807n')` holds the 64 bit value exactly where the number spelling
  // rounds. `wireNumberLiteral` decides the spelling, and it leaves a non-integer member as a
  // number, since `1.5n` would throw at import and no stored bigint equals 1.5 anyway.
  const set = sets.find((x) => x.column === c.name);
  if (set) {
    // On a numeric string wire no literal union can state the set: the driver spells one
    // admitted value many ways by declared scale ('1.00' for a stored 1, measured) and the
    // database admits them all. The DSL cannot run the canonical compare, so the base stays
    // `string` and `atNumericCanonNarrows` states the set as a narrow, the same escape hatch
    // the character caps use.
    if (comparisonWire(c) === 'numeric-string') return 'string';
    return set.kind === 'string'
      ? set.values.map((v) => `'${v.replace(/'/g, "\\'")}'`).join(' | ')
      : set.values.map((v) => wireNumberLiteral(c, v)).join(' | ');
  }
  // A parsed check compares the column to a scalar literal, which describes the array rather
  // than an element. Folded in anyway, `CHECK (tags = 'x')` became `('x')[]`, demanding that
  // every element equal 'x'.
  if (c.arrayDimensions) checks = [];
  if (c.enumValues && c.enumValues.length) {
    return c.enumValues.map((v) => `'${v.replace(/'/g, "\\'")}'`).join(' | ');
  }
  switch (c.tsType) {
    // ArkType constrains inside its string DSL rather than by chaining. Each form below was
    // checked against arktype itself, accepting a valid value and rejecting an invalid one,
    // because an expression it cannot parse throws at import and takes the router with it.
    case 'string': {
      // An equality check pins the value, which ArkType states as a literal type. Only on a
      // text wire: on a numeric string wire the driver's spelling varies by scale, so the
      // literal `'2.50'` rejected the '2.5' a bare numeric returns, and the equality is stated
      // by `atNumericCanonNarrows` instead.
      const eq = checks.find(
        (k) =>
          k.column === c.name &&
          k.operator === '=' &&
          k.kind === 'string' &&
          comparisonWire(c) === 'text'
      );
      if (eq) return `'${eq.value.replace(/'/g, "\\'")}'`;
      if (c.format === 'uuid') return 'string.uuid';
      // See the zod generator. ArkType states a pattern as a bare regex literal in its DSL.
      const pattern = c.format ? COLUMN_FORMATS[c.format] : undefined;
      if (pattern) return `/${pattern}/`;
      // Not `string <= n`. That counts UTF-16 code units, and both Postgres and MySQL count a
      // `varchar(n)` in characters, so ten thumbs-up characters are a valid row in a varchar(10)
      // and this refused it. The cap moves to a narrow on the object, where an exact count can be
      // written; a MySQL TEXT byte budget goes the same way.
      return 'string';
    }
    case 'number': {
      const { lower, upper, equals } = atNarrowRange(c, checks);
      if (equals !== undefined) return equals;
      // ArkType does accept both at once: `-2147483648 <= number.integer <= 2147483647` parses
      // and rejects 1.5. Preferring the bound alone, on the theory that a range implied
      // integrality, meant every `integer()` column accepted a fraction.
      const base = isIntegerColumn(c) ? 'number.integer' : 'number';
      const plan = atNumberPlan(c, checks);
      // The range has gone to a narrow, so the DSL admits every value the column stores and the
      // narrow decides the magnitude. See `atNumberPlan` for why.
      if (plan.kind === 'narrowed') return [base, ...plan.branches].join(' | ');
      const ranged = atRange(base, lower, upper);
      return plan.kind === 'union' ? `${ranged} | ${plan.branches.join(' | ')}` : ranged;
    }
    case 'bigint':
      // Bare here on purpose. The string DSL cannot carry this bound at all:
      // `bigint >= -9223372036854775808n` is a parse error, "Comparator >= must be followed by a
      // corresponding literal", and writing the bound as a number instead rounds it. The range
      // goes on as a narrow, the same builder the character caps use. See `atBigintNarrow`.
      return 'bigint';
    case 'boolean':
      return 'boolean';
    case 'Date':
      return atDateType(mode, coerceDates);
    case 'Uint8Array':
      // `'Uint8Array'` is not an ArkType keyword. It parses as an unresolvable alias and throws
      // at import, so every emitted module holding a binary column was unloadable rather than
      // merely wrong. `TypedArray.Uint8` is the keyword, and it accepts a Node Buffer too.
      return 'TypedArray.Uint8';
    case 'any':
      return 'unknown';
    default:
      return 'unknown';
  }
}

/**
 * `CHECK (cardinality(tags) >= 2)` as a bound on the array.
 *
 * ArkType bounds an array's length with the same operators it bounds a number with, so this is
 * one statement about the type rather than an opaque predicate beside it. `<>` has no such form
 * and is left unstated rather than approximated.
 */
function atCardinality(
  c: Column,
  cardinalities: CardinalityCheck[]
): { lower?: Bound; upper?: Bound; equals?: string } {
  let lower: Bound | undefined;
  let upper: Bound | undefined;
  let equals: string | undefined;
  if (!c.arrayDimensions) return {};
  for (const k of cardinalities.filter((x) => x.column === c.name)) {
    if (k.operator === '>=' || k.operator === '>') lower = { op: k.operator, value: k.value };
    else if (k.operator === '<=' || k.operator === '<') upper = { op: k.operator, value: k.value };
    else if (k.operator === '=') equals = k.value;
  }
  return { lower, upper, equals };
}

/**
 * The whole field line for an object-mode `point` or `line`, as a Type instance.
 *
 * The one column this generator cannot describe in the string DSL: ArkType parses `{` in a
 * definition string as an alias and throws `'{' is unresolvable`, measured, and it throws at
 * import, so an approximation here is a module nothing can load. `type({ x: 'number', y: 'number' })`
 * as the field value does work, and every wrapper the DSL path applies has an instance form that
 * was run rather than assumed:
 *
 *   `.array()` per dimension, `.or("null")` for a nullable column, `?` on the key for an optional
 *   one, `.atLeastLength`/`.moreThanLength`/`.atMostLength`/`.lessThanLength`/`.exactlyLength` for
 *   a cardinality CHECK, and `.default(() => (...))` for an applied default.
 *
 * The default is the one place this is deliberately narrower than the DSL path. ArkType validates
 * a default against the type at build time and throws when it does not fit, so a default that is
 * not an object of the declared number fields would make the emitted module unloadable. Those fall
 * back to an optional key, which is what the column without `applyDefaults` already emits. Not a
 * hole this shape introduced: the DSL path throws outright today for a tuple column carrying an
 * array default, `Expected an expression before '[0,0]'`, which is the same defect one step worse
 * and is reported separately.
 */
function atNumberObjectField(
  c: Column,
  mode: Mode,
  applyDefaults: boolean,
  cardinalities: CardinalityCheck[]
): string | undefined {
  const s = c.shape;
  if (s?.kind !== 'numberObject') return undefined;
  let expr = `type({ ${s.fields.map((f) => `${JSON.stringify(f)}: "number"`).join(', ')} })`;
  for (let i = 0; i < (c.arrayDimensions ?? 0); i++) expr += '.array()';
  const card = atCardinality(c, cardinalities);
  // A whole number or nothing: these methods take a length, and a spliced non-numeric literal
  // would be a syntax error in the emitted module rather than a missing constraint.
  const len = (v: string) => (/^\d+$/.test(v) ? v : undefined);
  const LOWER = { '>=': 'atLeastLength', '>': 'moreThanLength' } as const;
  const UPPER = { '<=': 'atMostLength', '<': 'lessThanLength' } as const;
  if (card.equals !== undefined) {
    const n = len(card.equals);
    if (n) expr += `.exactlyLength(${n})`;
  } else {
    for (const [b, table] of [
      [card.lower, LOWER],
      [card.upper, UPPER],
    ] as const) {
      if (!b) continue;
      const n = len(b.value);
      const method = (table as Record<string, string>)[b.op];
      if (n && method) expr += `.${method}(${n})`;
    }
  }
  if (c.nullable) expr += '.or("null")';
  let optional = false;
  if (mode !== 'select') {
    const d = c.defaultValue;
    const fits =
      mode === 'insert' &&
      applyDefaults &&
      d !== undefined &&
      (c.arrayDimensions
        ? false
        : d === null
          ? c.nullable
          : typeof d === 'object' &&
            s.fields.every((f) => typeof (d as Record<string, unknown>)[f] === 'number'));
    if (fits) expr += d === null ? '.default(null)' : `.default(() => (${JSON.stringify(d)}))`;
    else if (mode === 'update' || c.nullable || c.hasDefault) optional = true;
  }
  return `  ${JSON.stringify(optional ? `${c.name}?` : c.name)}: ${expr},`;
}

/**
 * An applied default, in the two places ArkType can hold one.
 *
 * `dsl` is the literal as the string DSL spells it, and only some values have one: `=` there is
 * followed by a literal, so an object, an array, a Date or a bigint has nothing to write. `expr`
 * is the JavaScript that `.default()` takes on the Type itself, which is where a field rendered
 * as a Type instance has to put its default whatever the value, since `type("string = 'GB'")`
 * throws "Defaultable definitions like 'number = 0' are only valid as properties in an object or
 * tuple" and takes the whole module with it.
 */
type AppliedDefault = { dsl?: string; expr: string };

/**
 * Whether a value survives `JSON.stringify` as itself.
 *
 * Not a formality. `JSON.stringify(Infinity)` is the string `null`, so
 * `doublePrecision().default(Infinity)` emitted `number = null`: ArkType refuses that at import,
 * and had it loaded, the schema would have filled in a different value than the database writes.
 * A Date, a Buffer, a bigint and any class instance are excluded here for the same reason, and
 * get their own arm below or no default at all.
 */
function atJsonValue(v: unknown): boolean {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return true;
  if (typeof v === 'number') return Number.isFinite(v);
  if (Array.isArray(v)) return v.every(atJsonValue);
  if (typeof v === 'object') {
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return false;
    return Object.values(v as Record<string, unknown>).every(atJsonValue);
  }
  return false;
}

/**
 * Whether a value can inhabit the type this file emits for the column, judged on kind alone.
 *
 * ArkType checks a default against its type when the module is built rather than when a row
 * arrives, so a mismatch is a `ParseError` at import: no verdict on any row at all. Kind is what
 * a generator can settle for itself. Whether the value also satisfies the column's *constraints*
 * (an enum's members, a uuid's shape, a range, a character cap) is a question about the schema,
 * and a default the column itself refuses is one the database refuses too.
 */
function atDefaultFits(c: Column, v: unknown, dims: number): boolean {
  // The dimensions belong to the list and everything below them describes an element. A null
  // element does not fit: `c.nullable` wraps the whole array, never its members.
  if (dims > 0) return Array.isArray(v) && v.every((e) => atDefaultFits(c, e, dims - 1));
  switch (c.shape?.kind) {
    case 'json':
    case 'custom':
      return atJsonValue(v);
    case 'buffer':
      // `TypedArray.Uint8`, which nothing reconstructible from JSON satisfies.
      return false;
    case 'tuple':
    case 'numberVector':
      return Array.isArray(v) && v.every((e) => typeof e === 'number' && Number.isFinite(e));
    case 'bitstring':
    case 'byteString':
      return typeof v === 'string';
  }
  switch (c.tsType) {
    case 'string':
      return typeof v === 'string';
    case 'number':
      // Still finite, and deliberately so now that a `real` column's *type* takes `NaN` and both
      // infinities. This question is not "does the type hold it" but "can this generator write it
      // down", and it cannot: the literal is emitted through `JSON.stringify`, which renders all
      // three as `null`, so a `.default(NaN)` would silently become a default of `null` and be
      // refused at import on a NOT NULL column. Declining leaves the key merely optional, which is
      // what a default this generator cannot reproduce already gets.
      return typeof v === 'number' && Number.isFinite(v);
    case 'boolean':
      return typeof v === 'boolean';
    case 'bigint':
      return typeof v === 'bigint' || (typeof v === 'number' && Number.isInteger(v));
    case 'Date':
      return v instanceof Date || typeof v === 'string' || typeof v === 'number';
    default:
      // Every remaining `tsType` renders as `unknown`, which holds anything reproducible.
      return atJsonValue(v);
  }
}

/**
 * The default to apply to a column, or nothing when none can be reproduced faithfully.
 *
 * Nothing is the honest answer more often than it looks. The analyzer already drops an SQL
 * default and a `$defaultFn`, since the database evaluates the one and Drizzle calls the other,
 * and the key is left merely optional. A literal this generator cannot write down exactly gets
 * the same treatment rather than a value that differs from what the database would have stored.
 */
function atDefault(c: Column, mode: Mode, applyDefaults: boolean): AppliedDefault | undefined {
  if (mode !== 'insert' || !applyDefaults) return undefined;
  const v = c.defaultValue;
  if (v === undefined) return undefined;
  const dims = c.arrayDimensions ?? 0;
  // A null default belongs to the column's nullability rather than to its element type. On a
  // non-nullable column ArkType refuses it at import: "Default must be a string (was null)".
  if (v === null) return c.nullable ? { dsl: 'null', expr: 'null' } : undefined;
  if (!atDefaultFits(c, v, dims)) return undefined;
  // A Date column is rebuilt as a Date whatever Drizzle stored. Its select schema types the
  // column as a Date, and under `coerceDates: 'none'` so does its insert schema, which refuses
  // the ISO string this used to emit: "Default for x must be a Date (was string)".
  if (c.tsType === 'Date' && dims === 0 && !c.shape) {
    const d = v instanceof Date ? v : new Date(v as string | number);
    if (Number.isNaN(d.getTime())) return undefined;
    // A non-primitive default has to arrive as a function: ArkType refuses a value outright,
    // "Non-primitive default must be specified as a function like () => ({my: 'object'})", which
    // is also what keeps one instance from being shared between parses.
    return { expr: `() => new Date(${JSON.stringify(d.toISOString())})` };
  }
  if (typeof v === 'bigint' || (c.tsType === 'bigint' && typeof v === 'number')) {
    // Both forms demand a bigint literal here, and `JSON.stringify` throws on a bigint rather
    // than rendering one, which used to end the whole generate run before a file was written.
    const literal = `${BigInt(v as bigint | number)}n`;
    return { dsl: literal, expr: literal };
  }
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
    const literal = JSON.stringify(v);
    return { dsl: literal, expr: literal };
  }
  // An object or an array. No DSL literal exists for either, and the value has to arrive through
  // a function, so both go on the builder.
  return atJsonValue(v) ? { expr: `() => (${JSON.stringify(v)})` } : undefined;
}

function atField(
  c: Column,
  mode: Mode,
  coerceDates: NonNullable<ValidationGenerateOptions['coerceDates']>,
  checks: ColumnCheck[] = [],
  sets: ColumnSet[] = [],
  inlineDefault?: AppliedDefault,
  cardinalities: CardinalityCheck[] = [],
  defaulted = false,
  /** The nominal brand this column carries, or nothing. See `@drzl/validation-core`'s branding. */
  brand?: string
): string {
  let t = atTypeForColumn(c, mode, coerceDates, checks, sets);
  // The element is parenthesised whenever it is anything but a bare keyword, because `[]` binds
  // tighter than every operator ArkType has: `'a' | 'b'[]` is the literal `'a'` or an array of
  // `'b'`, not an array of either. A plain keyword needs no parentheses and reads better without,
  // so `string[]` stays `string[]` while `('a' | 'b')[]` and `(string <= 255)[]` get them.
  const bare = /^[A-Za-z_][A-Za-z0-9_.]*$/.test(t);
  for (let i = 0; i < (c.arrayDimensions ?? 0); i++) t = bare && i === 0 ? `${t}[]` : `(${t})[]`;
  // Applied after the brackets and before the null union, so the bound binds to the array rather
  // than to the element or to the union.
  const card = atCardinality(c, cardinalities);
  if (card.equals !== undefined) t = `${t} == ${card.equals}`;
  else if (card.lower || card.upper) t = atRange(t, card.lower, card.upper);
  // ArkType writes a brand in the DSL itself, with `#`. Applied here, before the null union and
  // before the `?`, for the same reason as everywhere else: a brand is an intersection, and
  // branding a type that already admits null would delete the null arm from the inferred type
  // while the parser kept accepting it. `(number#users.id | null)` is the shape that says both.
  //
  // Every combination this reaches was parsed against arktype 2.2.3 rather than reasoned about:
  // a bare keyword, a bounded range, a `string.uuid`, a null union, an optional key and an
  // inline default all accept the `#` and all keep enforcing what they enforced.
  if (brand) t = `${t}#${brand}`;
  if (c.nullable) t = `(${t} | null)`;
  if (mode !== 'select') {
    // ArkType states a default in the DSL itself: `"string = 'GB'"`. That already makes the key
    // optional, and the two may not be combined: `{ "x?": "string = 'GB'" }` is refused with
    // "Only required keys may specify default values". So an applied default replaces the `?`
    // rather than joining it, wherever the default is finally written. `defaulted` is true even
    // when the value goes on the builder instead, because the key has to stay required either way.
    if (inlineDefault?.dsl !== undefined) t = `${t} = ${inlineDefault.dsl}`;
    else if (!defaulted && (mode === 'update' || c.nullable || c.hasDefault)) t = `${t}?`;
  }
  return t;
}

function renderObjectShape(
  cols: Column[],
  mode: Mode,
  coerceDates: NonNullable<ValidationGenerateOptions['coerceDates']>,
  checks: ColumnCheck[] = [],
  sets: ColumnSet[] = [],
  applyDefaults = false,
  cardinalities: CardinalityCheck[] = [],
  brands?: { plan: BrandPlan; tsName: string }
) {
  return cols
    .map((c) => {
      // The one shape with no DSL form at all, emitted as a Type instance instead. It builds the
      // whole line, key included, because ArkType marks optionality on the key when the value is a
      // Type rather than with a `?` inside the definition.
      const asType = atNumberObjectField(c, mode, applyDefaults, cardinalities);
      if (asType) return asType;
      const dflt = atDefault(c, mode, applyDefaults);
      // Unconditional, where this used to skip the bigint narrow whenever a default was applied.
      // That skip was documented here as a hole it left open, an insert schema unbounded while
      // select and update were bounded, and said closing it meant moving the default off the DSL
      // and onto the Type. `atDefault` and `onBuilder` below are that move, so the narrow and the
      // default now coexist and the skip is gone.
      const caps =
        atCapNarrows(c, mode) +
        atBigintNarrow(c, checks) +
        atNumericCanonNarrows(c, checks, sets) +
        atInequalityNarrows(c, checks) +
        atNonFiniteNarrow(c, checks) +
        // Mutually exclusive with the one above it: that one is reached only where the column
        // admits `NaN` and this one only where the server refuses one of the three.
        atNonFiniteRefusedNarrow(c, mode, checks, sets, !!dflt) +
        atDateNarrow(c, mode, coerceDates);
      // A defaultable definition is only valid as an object *property*: `type("bigint = 7")`
      // throws "Defaultable definitions like 'number = 0' are only valid as properties in an
      // object or tuple" at import. A field carrying a narrow is exactly that, a `type(...)` call
      // of its own, so its default cannot live in the string and goes to `.default()` on the Type
      // instead, where the narrow survives beside it. A value the DSL has no literal for takes the
      // same route whether or not the field is narrowed.
      const onBuilder = !!dflt && (caps !== '' || dflt.dsl === undefined);
      const dsl = atField(
        c,
        mode,
        coerceDates,
        checks,
        sets,
        onBuilder ? undefined : dflt,
        cardinalities,
        !!dflt,
        brands?.plan.brandOf(brands.tsName, c.name)
      );
      if (!caps && !onBuilder) return `  ${JSON.stringify(c.name)}: ${JSON.stringify(dsl)},`;

      // A Type instance rather than a DSL string, because neither cap is expressible in the DSL:
      // `string <= n` counts UTF-16 code units, which agrees with neither database. ArkType marks
      // optionality on the key when the value is a Type, so the `?` moves there.
      const optional = dsl.endsWith('?');
      const inner = optional ? dsl.slice(0, -1) : dsl;
      const key = JSON.stringify(optional ? `${c.name}?` : c.name);
      // The whole rendered type, unpicked no further. This used to strip the array brackets off
      // to narrow the element and then call `.array()` to put them back, which was correct only
      // for a bare `T[]`: a nullable array renders `(T[] | null)` and the union became the
      // element, and a two-dimensional array came out three deep. The dimensions belong to the
      // DSL, which already gets them right, and `atNarrow` walks into them instead.
      //
      // The default goes last, after the narrows, so ArkType checks it against the constraint it
      // is defaulting into: a value the column itself refuses is refused here too.
      const applied = onBuilder ? `.default(${dflt!.expr})` : '';
      return `  ${key}: type(${JSON.stringify(inner)})${caps}${applied},`;
    })
    .join('\n');
}

/**
 * `.narrow(...)` calls that belong on the object rather than on a field.
 *
 * `CHECK (start_date < end_date)` is a statement about the row. ArkType states one through
 * `.narrow`, which is its builder rather than its string DSL, so unlike every other constraint
 * this generator emits it appends to the `type({...})` call rather than living inside a field
 * string.
 *
 * Both sides are guarded for null first, reproducing SQL, where a comparison involving NULL
 * yields NULL and the CHECK passes.
 */
function atRowNarrows(rows: RowCheck[], cols: Column[]): string {
  const present = new Set(cols.map((c) => c.name));
  const OPS: Record<RowCheck['operator'], string> = {
    '>=': '>=',
    '>': '>',
    '<=': '<=',
    '<': '<',
    '=': '===',
    '<>': '!==',
  };
  return (
    rows
      // A check naming a column this mode does not carry cannot be evaluated.
      .filter((r) => present.has(r.left) && present.has(r.right))
      .map((r) => {
        const l = `o[${JSON.stringify(r.left)}]`;
        const rt = `o[${JSON.stringify(r.right)}]`;
        const msg = JSON.stringify(
          `${r.name ? `${r.name}: ` : ''}${r.left} ${r.operator} ${r.right}`
        );
        return `.narrow((o, ctx) => ${l} == null || ${rt} == null || ${l} ${OPS[r.operator]} ${rt} || ctx.mustBe(${msg}))`;
      })
      .join('')
  );
}

/**
 * `CHECK (length(name) >= 3)` as a narrow on the object.
 *
 * It cannot be `string >= 3`. ArkType's string bound counts UTF-16 code units and SQL's
 * `length()` counts characters, so three thumbs-up characters are six units to ArkType. For a
 * minimum that only under-enforces; for a maximum it refuses rows the database accepts. The
 * spread operator counts characters, and a narrow is where an expression can be written at all,
 * so both ends go here rather than one being right and the other quietly wrong.
 *
 * Null and absent both pass, matching SQL, where a check involving NULL is satisfied.
 */
/**
 * One field-level narrow, whose predicate reaches the element of an array column.
 *
 * Every constraint this file puts on a field describes a *value*: how many characters it has, what
 * range it lies in. For an array column that is a statement about each element, while the column's
 * own nullability is a statement about the list. The two used to be separated by string surgery:
 * the rendered type had a trailing `[]` stripped off to recover the element, the narrow went on
 * that, and `.array()` put the list back.
 *
 * It only ever worked when nothing else was wrapped around the brackets. A nullable array renders
 * as `(bigint[] | null)`, so the whole union became the "element" and `.array()` wrapped it: the
 * schema then refused `null` and `[1n]`, accepted `[[1n]]` and `[null]`, and for a bigint would
 * not even compile, since `>=` cannot be applied to `bigint[]`. A two-dimensional array came out a
 * dimension too deep for the same reason.
 *
 * So the narrow stays on the whole value, where the DSL string is already correct about
 * dimensions, nullability and any cardinality bound, and the predicate walks in one `.every` per
 * dimension instead. `.every` on an empty list is true, which is right: a list with no elements
 * breaks no constraint on elements. Null passes at every level, matching SQL, where a comparison
 * involving NULL leaves the check satisfied.
 *
 * A narrow is not reached at all unless the base type already matched, so the `.every` is only
 * ever called on something ArkType has confirmed is an array.
 */
function atNarrow(c: Column, predicate: (v: string) => string, message: string): string {
  const dims = c.arrayDimensions ?? 0;
  // `v` for the value itself, so a non-array column emits exactly what it always did.
  const name = (i: number) => (i === 0 ? 'v' : `e${i}`);
  let body = predicate(name(dims));
  for (let i = dims; i > 0; i--) {
    body = `${name(i - 1)}.every((${name(i)}) => ${name(i)} == null || ${body})`;
  }
  return `.narrow((v, ctx) => v == null || ${body} || ctx.mustBe(${JSON.stringify(message)}))`;
}

/**
 * `CHECK (col <> 'banned')` as a narrow, because ArkType's DSL cannot state a negation.
 *
 * Both spellings that look like they would work were measured on 2.2.3 and neither does:
 * `string & !'banned'` is a parse error ("'!'banned'' is unresolvable"), and
 * `Exclude<string, 'banned'>` parses and then accepts `'banned'`. A narrow is the only form that
 * enforces anything, and it is the same escape hatch the character caps and the bigint bound
 * already use. Until this existed the constraint was emitted as a bare `string`, so a parsed CHECK
 * that zod, valibot and effect all enforced was silently enforced by nothing here.
 *
 * Null passes, reproducing SQL: `NULL <> 'banned'` is NULL and a CHECK passes on NULL. `atNarrow`
 * supplies that guard, and the array walk with it.
 *
 * The numeric string wire is excluded because `atNumericCanonNarrows` states `<>` there already,
 * over the canonical spelling that is the only comparison that meets that driver. An array column
 * is excluded because a scalar comparison describes an element rather than the column, which is
 * the same reason the TypeBox generator drops parsed checks on one.
 */
function atInequalityNarrows(c: Column, checks: ColumnCheck[]): string {
  if (comparisonWire(c) === 'numeric-string' || c.arrayDimensions) return '';
  return checks
    .filter((k) => k.column === c.name && k.operator === '<>')
    .map((k) => {
      // Spelled in the column's wire type, for the reason the zod generator records: `v !== 1` is
      // true of every `1n` a bigint-mode column returns, so the check would enforce nothing.
      const rhs = k.kind === 'string' ? JSON.stringify(k.value) : wireNumberLiteral(c, k.value);
      const shown = k.kind === 'string' ? `'${k.value}'` : k.value;
      const label = `${k.name ? `${k.name}: ` : ''}${c.name} <> ${shown}`;
      return atNarrow(c, (v) => `${v} !== ${rhs}`, label);
    })
    .join('');
}

/**
 * The equality class on a numeric string wire, as narrows over the canonical spelling.
 *
 * The driver spells one admitted value many ways by declared scale ('1', '1.00', measured), and
 * the database compares them as numbers, so a DSL literal can never meet the wire. The narrow is
 * the same escape hatch the character caps use, over the `DrzlNumericCanon` helper the preamble
 * emits; `needsNumericCanon` in validation-core is the shared condition that keeps the two in
 * step, for the reason the TypeBox generator records on `tbNeedsCapKind`.
 *
 * `<>` rides here too. It is stated on the other wires as well, by `atInequalityNarrows`; here it
 * has to go through the canonical spelling, because on this wire a literal comparison never meets
 * the driver. Ranges stay with the base pattern, unstated, as they always were here.
 */
function atNumericCanonNarrows(c: Column, checks: ColumnCheck[], sets: ColumnSet[]): string {
  if (comparisonWire(c) !== 'numeric-string') return '';
  let out = '';
  const set = sets.find((x) => x.column === c.name);
  if (set) {
    const members = canonicalMembers(set.values);
    out += atNarrow(
      c,
      (v) =>
        `(${members.map((m) => `${NUMERIC_CANON_NAME}(${v}) === ${JSON.stringify(m)}`).join(' || ')})`,
      describeSet(set)
    );
  }
  for (const k of checks.filter(
    (x) => x.column === c.name && (x.operator === '=' || x.operator === '<>')
  )) {
    const canon = JSON.stringify(canonicalNumericText(k.value));
    const op = k.operator === '=' ? '===' : '!==';
    const label = `${k.name ? `${k.name}: ` : ''}${c.name} ${k.operator} ${
      k.kind === 'string' ? `'${k.value}'` : k.value
    }`;
    out += atNarrow(c, (v) => `${NUMERIC_CANON_NAME}(${v}) ${op} ${canon}`, label);
  }
  return out;
}

/**
 * A bigint column's range as a narrow, because the string DSL cannot state one.
 *
 * `type('bigint >= -9223372036854775808n')` throws "Comparator >= must be followed by a
 * corresponding literal", and the same bound written as a number rounds: 9223372036854775807
 * is not representable as a double. So this generator emitted a bare `bigint` and accepted
 * `2n ** 70n`, which every other generator rejects and which no int64 column can hold, so the
 * schema promised a write the database refuses. The packed gate had it waived on all three
 * dialects. Being looser than the first-party validator is not what made it wrong, though an
 * earlier version of this sentence said it was the one direction generated output must never
 * take: that gate counts its looser entries and most of them run that way.
 *
 * A narrow can hold it, exactly as the character caps do. Null passes, matching SQL and matching
 * the cap narrows, so the guard belongs here rather than in a wrapping union.
 */
function atBigintNarrow(c: Column, checks: ColumnCheck[]): string {
  if (c.tsType !== 'bigint' || c.shape) return '';
  const { lower, upper, equals } = atNarrowRange(c, checks);
  // A bigint literal has to be an integer: `1.5n` is a syntax error, and an emitted module that
  // does not parse throws at import and takes everything importing it with it. A bound this
  // cannot render is left off rather than rendered wrongly.
  const literal = (v: string) => (/^-?\d+$/.test(v) ? `${v}n` : undefined);
  const parts: ((v: string) => string)[] = [];
  if (equals !== undefined) {
    const e = literal(equals);
    if (!e) return '';
    parts.push((v) => `${v} === ${e}`);
  } else {
    for (const b of [lower, upper]) {
      if (!b) continue;
      const l = literal(b.value);
      if (!l) return '';
      parts.push((v) => `${v} ${b.op} ${l}`);
    }
  }
  if (!parts.length) return '';
  return atNarrow(
    c,
    (v) => `(${parts.map((p) => p(v)).join(' && ')})`,
    equals !== undefined
      ? `exactly ${equals}`
      : `between ${lower?.value ?? 'any'} and ${upper?.value ?? 'any'}`
  );
}

/**
 * The range of a number column, as a narrow, wherever `atNumberPlan` took it out of the DSL.
 *
 * The type there is the bare number plus a branch for each non-finite value the column stores, so
 * this is the only thing left holding the magnitude: without it a `real` would accept 1e300, which
 * Postgres refuses. The bound is pasted as a JavaScript literal, which reads every form the DSL
 * refuses, the 39-digit float32 edge included, as the double it names.
 *
 * The non-finite values the column stores pass without the range, and only those: every value the
 * escape lets through is one the type above already admitted.
 */
function atNonFiniteNarrow(c: Column, checks: ColumnCheck[]): string {
  if (c.tsType !== 'number' || c.shape) return '';
  if (atNumberPlan(c, checks).kind !== 'narrowed') return '';
  const { lower, upper } = atNarrowRange(c, checks);
  const parts: ((v: string) => string)[] = [];
  for (const b of [lower, upper]) {
    if (b) parts.push((v) => `${v} ${b.op} ${b.value}`);
  }
  if (!parts.length) return '';
  const { nan, infinity } = nonFiniteAccepted(c);
  const escape = (v: string) =>
    nan && infinity
      ? `!Number.isFinite(${v})`
      : nan
        ? `Number.isNaN(${v})`
        : infinity
          ? `${v} === Infinity || ${v} === -Infinity`
          : undefined;
  const range = `between ${lower?.value ?? 'any'} and ${upper?.value ?? 'any'}`;
  const stored = [nan ? 'NaN' : '', infinity ? 'an infinity' : ''].filter(Boolean).join(', ');
  return atNarrow(
    c,
    (v) => {
      const inRange = `(${parts.map((p) => p(v)).join(' && ')})`;
      const pass = escape(v);
      return pass ? `(${pass} || ${inRange})` : inRange;
    },
    stored ? `${stored}, or ${range}` : range
  );
}

/**
 * Whether the rendered field will be one branch of a union rather than a type standing alone.
 *
 * Two things this file writes put a number beside a unit branch. `| null` for a nullable column is
 * one, and it is visible on the object itself. The `?` for an optional key is the other, and it is
 * visible through `schema.get(key)`, where the field comes back as `T | undefined`; the object
 * keeps checking a present key against `T` alone, so a whole row parses correctly and the field
 * pulled out of the same schema does not.
 *
 * Read off `atField` rather than guessed, and it has to stay that way: the `?` is applied there
 * under exactly this condition, and a default replaces it rather than joining it, which is what
 * `defaulted` carries. A default does not spare a *nullable* column, whose `| null` is still there.
 */
function atUnionArm(c: Column, mode: Mode, defaulted: boolean): boolean {
  if (c.nullable) return true;
  if (mode === 'select' || defaulted) return false;
  return mode === 'update' || c.hasDefault;
}

/**
 * The non-finite doubles a column stores none of, refused where the string DSL stops refusing them.
 *
 * The mirror image of `atNonFiniteNarrow`, and the dialect is the whole of the difference, read off
 * the flags the analyzer sets rather than off the dialect itself. Postgres really does store `NaN`
 * and both infinities in a float and hand them back, so a schema there must take them; a real MySQL
 * 8.4.11 answers `ER_WARN_DATA_OUT_OF_RANGE` for all three on a `float`, a `double` and a `real`,
 * measured on the binary prepared path, so a schema there must not. SQLite states neither, because
 * it stores both infinities and turns `NaN` into NULL, and it keeps whatever ArkType does.
 *
 * Two leaks with two different shapes, and one narrow answers whichever is present:
 *
 * `NaN` needs a union arm. A bounded ArkType number stops refusing it the moment it becomes one
 * branch beside a unit, because `NaN` is the one value that compares false against both ends of a
 * range. Both arms this file writes are such a union: `| null` for a nullable column, visible on the
 * object itself, and the `?` on an optional key, visible through `schema.get(key)`.
 *
 * An infinity needs no arm at all. A bare `number` takes both wherever it stands, and only a range
 * holds them back, one end each: `number >= 0` still takes `Infinity`. So the leak is every mode
 * and both paths on a column with no range, which is what MySQL's `double` and `real` are, since
 * every finite JS number fits in an 8 byte float and no finite bound on one is truthful. MySQL's
 * `float` carries the float32 range and was never affected.
 *
 * Measured on the installed ArkType, asserted in this package's `nan-union-arm` and
 * `mysql-infinity` specs rather than remembered:
 *
 *   `min <= number <= max`            refuses NaN,  refuses both infinities
 *   `(min <= number <= max | null)`   ACCEPTS NaN,  refuses both infinities and 1e300
 *   `{ "x?": "min <= number <= max" }`  the object refuses NaN, `.get("x")` ACCEPTS it
 *   `number`                          refuses NaN,  ACCEPTS both infinities, everywhere
 *   `(number | null)`                 ACCEPTS NaN,  ACCEPTS both infinities
 *   `number >= 0`                     refuses NaN,  ACCEPTS `Infinity`, refuses `-Infinity`
 *   `(number.integer | null)`         refuses NaN,  refuses both infinities
 *
 * `Number.isFinite` is false for `NaN` too, so where the column refuses all three one narrow states
 * the whole answer and the `NaN` one would be bytes in the consumer's bundle for a verdict already
 * reached. Where a range already holds the infinities back, `NaN` is what is left.
 *
 * The integers are spared either way, because integrality is a predicate rather than a comparison
 * and every non-finite number fails it, so no integer column pays for this.
 *
 * A narrow rather than a union branch or a keyword, because there is no keyword for it. Every
 * number keyword ArkType has was tried inside a `| null`: `number.integer` and `number.epoch`
 * refuse `NaN` and also refuse `1.5`, `number.safe` leaks exactly as a bare range does, and the
 * three unit keywords intersect with a range to an unsatisfiable type that throws at import.
 *
 * The guards below mirror the arms of `atTypeForColumn` that render something other than a bare or
 * ranged `number`. A set, an enum and an equality all render as literals, which none of the three
 * is, so a narrow beside them would again be bytes for a verdict already reached.
 */
function atNonFiniteRefusedNarrow(
  c: Column,
  mode: Mode,
  checks: ColumnCheck[],
  sets: ColumnSet[],
  defaulted: boolean
): string {
  if (c.tsType !== 'number' || c.shape) return '';
  if (c.enumValues && c.enumValues.length) return '';
  if (sets.some((s) => s.column === c.name)) return '';
  // The same discard `atTypeForColumn` makes: a scalar check describes an element, never the list.
  const { lower, upper, equals } = atNarrowRange(c, c.arrayDimensions ? [] : checks);
  if (equals !== undefined) return '';
  if (isIntegerColumn(c)) return '';

  // Both ends declared is what refuses both infinities; one end refuses one of them and none
  // refuses neither. The analyzer sets the two flags as a pair, so the column reaching this is one
  // the server refuses every non-finite value on and `Number.isFinite` is exactly its answer.
  const refused = nonFiniteRefused(c);
  if (refused.infinity && refused.nan && !(lower && upper)) {
    return atNarrow(c, (v) => `Number.isFinite(${v})`, 'a finite number');
  }

  // The column stores `NaN` and the schema has to take it. `atNonFiniteNarrow` holds that side.
  if (nonFiniteAccepted(c).nan) return '';
  if (!atUnionArm(c, mode, defaulted)) return '';
  return atNarrow(c, (v) => `!Number.isNaN(${v})`, 'a number, not NaN');
}

/**
 * The other half of a coerced date: that what is being coerced really is one.
 *
 * `atDateType` above puts `COERCIBLE_DATE_STRING` in the DSL, which gates the *shape* of the
 * string. Nothing gated the result, and the two are not the same question: `'hello'`, `'zzz'`,
 * `'25:99:99'`, `'not-a-uuid'`, `'10.0.0.1'` and a 300-character run of `x` are none of them bare
 * numbers, so every one of them matched the pattern and this generator accepted it while Postgres
 * refuses all of them. See `parsesToADate`.
 *
 * The same question, asked once, covers the epoch branch beside it. A number carries no notation to
 * gate, so the DSL says only `number`, and every number that is not a date is caught here instead:
 * ArkType's `number` refuses `NaN` on its own and takes both infinities, measured, and being finite
 * is not enough either, since the `Date` range ends at +-8.64e15 and `1e300` is a good number and
 * not a date.
 *
 * A narrow rather than a union branch, because a branch is the wrong direction: a union admits
 * more and this has to admit less. The constraint is a predicate over the result of a call, which
 * the string DSL cannot state at all, so it lands where the character caps, the bigint range and
 * the non-finite range already are.
 *
 * The union defect recorded on `atNumberPlan` is *not* the reason, and it does not apply. That one
 * is the discriminator failing to match `NaN` specifically, which is why the rule there is that
 * two branches are always safe and so is any number of them with no `NaN` among them. A nullable
 * date column emits four here, `(Date | number | /.../ | null)`, and it was run rather than
 * assumed: null, a `Date`, an epoch and `'2020-01-01'` are all accepted and `'hello'` is not.
 *
 * The narrow sits on the whole value, as every other narrow in this file does, so it has to let a
 * `Date` through: another branch of the union is a real `Date` and this must not turn it away. That
 * is what the `typeof` guard is for, and it is why the predicate is a disjunction where the
 * TypeBox branch carries a conjunction, since there each check sits on one branch alone.
 *
 * The guard changes no verdict for a `Date`, and that was measured rather than assumed: an Invalid
 * `Date` instance is refused by ArkType's own `Date` keyword before a narrow is consulted, on all
 * three `coerceDates` settings and in all four generators. What reaches this predicate is therefore
 * a valid `Date`, a string or a number, and `new Date(aValidDate)` has the same timestamp. So for a
 * `Date` the guard buys clarity and one skipped allocation rather than a different answer; for a
 * number it is load-bearing, since that is the branch nothing else checks.
 */
function atDateNarrow(
  c: Column,
  mode: Mode,
  coerceDates: NonNullable<ValidationGenerateOptions['coerceDates']>
): string {
  if (c.tsType !== 'Date' || c.shape) return '';
  // The same three-way answer `atDateType` gives, so the narrow is present exactly where the
  // coercing branches it narrows are.
  if (coerceDates === 'none') return '';
  if (coerceDates === 'input' && mode === 'select') return '';
  return atNarrow(
    c,
    (v) =>
      `((typeof ${v} !== 'string' && typeof ${v} !== 'number') || ` +
      `${parsesToADate(`new Date(${v})`)})`,
    'a date the runtime can parse'
  );
}

/**
 * Column caps as narrows: characters for `varchar(n)`, bytes for MySQL's TEXT family.
 *
 * Neither is expressible in the string DSL. `string <= n` counts UTF-16 code units, which is a
 * third measurement, agreeing with neither. Both databases count `varchar(n)` in characters and
 * MySQL counts `tinytext` in bytes, so both are written out here rather than approximated.
 */
function atCapNarrows(c: Column, mode: Mode): string {
  // A byte-string column is the one shaped column that carries a cap. It reaches this function
  // rather than stating the cap in its own DSL because neither of its two measurements is
  // expressible there, and because which one applies depends on the mode: n code points is what
  // the column can return, n bytes is what the server accepts. Both were measured against MySQL
  // 8.4; see the analyzer's `ColumnShape`.
  if (c.shape?.kind === 'byteString') {
    const n = c.shape.length;
    if (!n) return '';
    return mode === 'select'
      ? atNarrow(c, (v) => codePointCompare(v, '<=', n), `at most ${n} characters`)
      : atNarrow(c, (v) => `new TextEncoder().encode(${v}).length <= ${n}`, `at most ${n} bytes`);
  }
  // The byte budget of MySQL's blob family, a buffer column from drizzle 1.0.0-rc.6 on. A
  // `TypedArray.Uint8` states no length in the DSL, and the count is the plain `byteLength`.
  if (c.shape?.kind === 'buffer') {
    const n = c.maxBytes;
    return n ? atNarrow(c, (v) => `${v}.byteLength <= ${n}`, `at most ${n} bytes`) : '';
  }
  if (c.tsType !== 'string' || c.shape) return '';
  const out: string[] = [];
  if (c.maxLength) {
    out.push(
      atNarrow(c, (v) => codePointCompare(v, '<=', c.maxLength!), `at most ${c.maxLength} characters`)
    );
  }
  if (c.maxBytes) {
    out.push(
      atNarrow(
        c,
        (v) => `new TextEncoder().encode(${v}).length <= ${c.maxBytes}`,
        `at most ${c.maxBytes} bytes`
      )
    );
  }
  return out.join('');
}

/**
 * `length(col)` and `octet_length(col)` as narrows on the object.
 *
 * On the object rather than on the field, which is where ArkType has to put them. The measurement
 * still depends on the column, so the column is looked up here and `lengthMeasure` answers it: a
 * clause naming a column this schema does not carry, or one whose shape answers no count, is
 * dropped rather than measured the wrong way.
 */
function atLengthNarrows(lengths: LengthCheck[], cols: Column[]): string {
  const byName = new Map(cols.map((c) => [c.name, c]));
  return lengths
    .flatMap((k) => {
      const col = byName.get(k.column);
      const measure = col && lengthMeasure(col, k);
      if (!measure) return [];
      const v = `o[${JSON.stringify(k.column)}]`;
      const msg = JSON.stringify(lengthCheckLabel(k));
      const test = measureCompare(measure, v, k.operator, k.value);
      return [`.narrow((o, ctx) => ${v} == null || ${test} || ctx.mustBe(${msg}))`];
    })
    .join('');
}

/** Every CHECK on a table that the shared parser understands, split by what it constrains. */
function parsedChecksFor(table: Table) {
  // `table.dialect` decides what `length()` counts: characters on Postgres and SQLite, bytes on
  // MySQL. See `parseCheck`.
  const parsed = (table.checks ?? []).map((k) => parseCheck(k.expression, k.name, table.dialect));
  // The wire policy, exactly as in the zod generator: quoted literals the database compares
  // numerically come back respelled number-kind, and clauses no exact compare can state are
  // dropped, left to the base type and reported by the constraint ledger.
  const { checks, sets } = applyWirePolicy(
    table.columns,
    parsed.flatMap((p) => (p.ok ? p.checks : [])),
    parsed.flatMap((p) => (p.ok ? (p.sets ?? []) : []))
  );
  return {
    checks,
    sets,
    rows: parsed.flatMap((p) => (p.ok ? (p.rows ?? []) : [])),
    lengths: parsed.flatMap((p) => (p.ok ? (p.lengths ?? []) : [])),
    cardinalities: parsed.flatMap((p) => (p.ok ? (p.cardinalities ?? []) : [])),
  };
}

/** Push a rendered block one level deeper, so the nested object reads as one. */
function indentBlock(code: string, by = '  '): string {
  return code
    .split('\n')
    .map((line) => (line ? by + line : line))
    .join('\n');
}

/**
 * One object of a nested payload, with its relations expanded inline.
 *
 * A Type instance as a property value, rather than a string reference into a `scope`. ArkType is
 * the one library here that *cannot* express a forward reference outside a scope at all: a plain
 * `type({ posts: () => Post.array() })` throws `Cannot access 'Post' before initialization` at
 * module load, which is a generated file that cannot be imported. Expanding inline sidesteps the
 * question entirely, and every form used here was run: a nested Type, `.array()` over one,
 * `.or("null")` over one, and `.array()` over a Type that already carries a `.narrow`.
 */
function renderNestedObject(
  node: NestedNode,
  mode: NestedMode,
  coerceDates: NonNullable<ValidationGenerateOptions['coerceDates']>,
  applyDefaults: boolean,
  brands?: BrandPlan
): string {
  const all = mode === 'insert' ? insertColumns(node.table) : selectColumns(node.table);
  const cols = nestedNodeColumns(all, node);
  const { checks, sets, rows, lengths, cardinalities } = parsedChecksFor(node.table);
  const fields = renderObjectShape(
    cols,
    mode,
    coerceDates,
    checks,
    sets,
    applyDefaults,
    cardinalities,
    brands ? { plan: brands, tsName: node.table.tsName } : undefined
  );

  const arms = node.arms.map((arm) => {
    const notes = nestedArmNotes(arm)
      .map((n) => `  // ${n}\n`)
      .join('');
    const child = renderNestedObject(arm.child, mode, coerceDates, applyDefaults, brands);
    // A to-one may come back null: a relational query returns null where there is no matching
    // row, and accepting it never turns away something the query produced. The `?` on the key is
    // ArkType's optional, because which relations a payload carries is the caller's choice on a
    // write and the `with` clause's on a read.
    const value = arm.single
      ? `${indentBlock(child).trimStart()}.or("null")`
      : `${indentBlock(child).trimStart()}.array()`;
    return `${notes}  ${JSON.stringify(`${arm.key}?`)}: ${value},`;
  });

  const body = [fields, ...arms].filter(Boolean).join('\n');
  return `type({\n${body}\n})${atRowNarrows(rows, cols)}${atLengthNarrows(lengths, cols)}`;
}

/** The nested exports for one table, or nothing when it has no relations to describe. */
function renderNestedSchemas(
  table: Table,
  affix: ResolvedAffix,
  coerceDates: NonNullable<ValidationGenerateOptions['coerceDates']>,
  applyDefaults: boolean,
  plans: Partial<Record<NestedMode, NestedNode>>,
  brands?: BrandPlan
): string {
  const out: string[] = [];
  for (const mode of ['insert', 'select'] as const) {
    const plan = plans[mode];
    if (!plan) continue;
    const name = nestedSchemaName(mode, table.tsName, affix);
    const tname = nestedTypeName(mode, table.tsName, affix);
    const expr = renderNestedObject(plan, mode, coerceDates, applyDefaults, brands);
    out.push(`export const ${name} = ${expr};\n\nexport type ${tname} = typeof ${name}["infer"];`);
  }
  return out.length ? `\n${out.join('\n\n')}\n` : '';
}

/**
 * The nested plans for one table, built once per mode.
 *
 * Returned as a partial map because the two modes disagree per table: a table that is only ever a
 * child has a nested select and no nested insert, and emitting an insert one anyway would put a
 * byte-for-byte copy of the plain insert schema in the file under a second name.
 */
function nestedPlansFor(
  table: Table,
  analysis: Analysis,
  depth: number
): Partial<Record<NestedMode, NestedNode>> {
  const out: Partial<Record<NestedMode, NestedNode>> = {};
  for (const mode of ['insert', 'select'] as const) {
    // A read-only relation refuses every write, so it has no insert schema to nest into.
    if (mode === 'insert' && table.readOnly) continue;
    const plan = buildNestedPlan(table, analysis.tables, analysis.relations ?? [], mode, depth);
    if (plan) out[mode] = plan;
  }
  return out;
}

function renderTableSchemas(
  table: Table,
  affix: ResolvedAffix,
  coerceDates: NonNullable<ValidationGenerateOptions['coerceDates']>,
  applyDefaults = false,
  wantsDuplicateFinder = false,
  nested: Partial<Record<NestedMode, NestedNode>> = {},
  brands?: BrandPlan
) {
  const T = table.tsName;
  const insertSchema = schemaName('insert', T, affix);
  const updateSchema = schemaName('update', T, affix);
  const selectSchema = schemaName('select', T, affix);
  const insertType = typeName('insert', T, affix);
  const updateType = typeName('update', T, affix);
  const selectType = typeName('select', T, affix);
  const insertCols = insertColumns(table);
  const updateCols = updateColumns(table);
  const selectCols = selectColumns(table);
  const { checks, sets, rows, cardinalities, lengths } = parsedChecksFor(table);
  const forBrands = brands ? { plan: brands, tsName: T } : undefined;
  const bodyInsert = renderObjectShape(
    insertCols,
    'insert',
    coerceDates,
    checks,
    sets,
    applyDefaults,
    cardinalities,
    forBrands
  );
  const bodyUpdate = renderObjectShape(
    updateCols,
    'update',
    coerceDates,
    checks,
    sets,
    applyDefaults,
    cardinalities,
    forBrands
  );
  const bodySelect = renderObjectShape(
    selectCols,
    'select',
    coerceDates,
    checks,
    sets,
    applyDefaults,
    cardinalities,
    forBrands
  );
  // Uniqueness is a fact about the table, so no per-row schema can see it. This checks the
  // half that needs no database: whether a batch collides with itself.
  const finder = wantsDuplicateFinder
    ? renderDuplicateFinder(table, `findDuplicate${T}`, insertType)
    : undefined;
  const duplicates = finder ? `\n${finder}\n` : '';

  const nestedCode = renderNestedSchemas(table, affix, coerceDates, applyDefaults, nested, brands);

  // The brand read back off the schema that carries it, rather than written out a second time.
  const brandAliases = (brands?.aliasesFor(T) ?? [])
    .map(
      (a) =>
        `/** The nominal type of ${T}.${a.column}. */\n` +
        `export type ${a.alias} = (typeof ${selectSchema})["infer"][${JSON.stringify(a.column)}];`
    )
    .join('\n\n');
  const brandCode = brandAliases ? `\n${brandAliases}\n` : '';

  // The canonical helper, once per file that compares on a numeric string wire, nested tables
  // included: their fields render into this same module. Conditional because an unused
  // declaration fails `noUnusedLocals` downstream.
  const nestedNodeTables = (node: NestedNode): Table[] => [
    node.table,
    ...node.arms.flatMap((a) => nestedNodeTables(a.child)),
  ];
  const involved = [
    table,
    ...Object.values(nested).flatMap((plan) => (plan ? nestedNodeTables(plan) : [])),
  ];
  const canonPreamble = involved.some((t) => {
    const own = parsedChecksFor(t);
    return needsNumericCanon(t.columns, own.checks, own.sets);
  })
    ? `\n${NUMERIC_CANON_SOURCE}`
    : '';

  return `import { type } from 'arktype';
${canonPreamble}
export const ${insertSchema} = type({
${bodyInsert}
})${atRowNarrows(rows, insertCols)}${atLengthNarrows(lengths, insertCols)};

export const ${updateSchema} = type({
${bodyUpdate}
})${atRowNarrows(rows, updateCols)}${atLengthNarrows(lengths, updateCols)};

export const ${selectSchema} = type({
${bodySelect}
})${atRowNarrows(rows, selectCols)}${atLengthNarrows(lengths, selectCols)};

export type ${insertType} = typeof ${insertSchema}["infer"];
export type ${updateType} = typeof ${updateSchema}["infer"];
export type ${selectType} = typeof ${selectSchema}["infer"];
${brandCode}${nestedCode}${duplicates}`;
}

export interface ArkTypeGenerateOptions extends ValidationGenerateOptions {
  outputHeader?: { enabled?: boolean; text?: string };
  /**
   * Also emit `findDuplicate<Table>` beside the schemas: the rows in a batch that collide with an
   * earlier row on a unique constraint.
   *
   * Uniqueness is the one constraint a per-row validator structurally cannot see, since it is a
   * fact about the table. This checks the half that needs no database. Off by default, because
   * generated code ships in the consumer's bundle.
   */
  duplicateFinder?: boolean;
}

export class ArkTypeGenerator implements ValidationRenderer<ArkTypeGenerateOptions> {
  readonly library = 'arktype' as const;
  constructor(private analysis: Analysis) {}

  async generate(opts: ArkTypeGenerateOptions) {
    const fs = fileWriter(opts.fileSink);
    const path = await import('node:path');
    const out = path.resolve(process.cwd(), opts.outDir);
    const files: string[] = [];
    await fs.mkdir(out, { recursive: true });
    const affix = resolveAffix(opts);
    const coerceDates = opts.coerceDates ?? 'input';
    const fileSuffix = opts.fileSuffix ?? DEFAULT_FILE_SUFFIX;
    // File names deliberately stay on the raw Drizzle export name: affixes and tableCase
    // rename identifiers, never modules, so the barrel and importPath keep resolving.
    const nestedDepth = opts.nestedSchemas
      ? resolveNestedDepth(opts.nestedDepth, (m) => console.warn(m))
      : 0;
    // Built once for the whole analysis, because a foreign key is branded after the table it
    // points at and no single table knows that.
    const brands = buildBrandPlan(this.analysis.tables, opts.branded);
    for (const note of brands?.notes ?? []) console.warn(`[drzl] ${note}`);
    for (const table of this.analysis.tables) {
      const filePath = path.join(out, moduleFileName(table.tsName, fileSuffix));
      const code = renderTableSchemas(
        table,
        affix,
        coerceDates,
        !!opts.applyDefaults,
        !!opts?.duplicateFinder,
        opts.nestedSchemas ? nestedPlansFor(table, this.analysis, nestedDepth) : {},
        brands
      );
      const formatted = await formatCode(
        buildHeader(opts.outputHeader) + code,
        filePath,
        opts.format
      );
      await fs.writeFile(filePath, formatted, 'utf8');
      files.push(filePath);
    }
    const indexPath = path.join(out, 'index.ts');
    const indexCode = this.defaultIndex(this.analysis, opts);
    const indexFormatted = await formatCode(
      buildHeader(opts.outputHeader) + indexCode,
      indexPath,
      opts.format
    );
    await fs.writeFile(indexPath, indexFormatted, 'utf8');
    files.push(indexPath);
    return files;
  }

  renderTable(table: Table, opts?: ArkTypeGenerateOptions) {
    return renderTableSchemas(
      table,
      resolveAffix(opts),
      opts?.coerceDates ?? 'input',
      !!opts?.applyDefaults,
      !!opts?.duplicateFinder,
      {},
      buildBrandPlan(this.analysis.tables, opts?.branded)
    );
  }

  private defaultIndex(analysis: Analysis, opts: ArkTypeGenerateOptions) {
    const fileSuffix = opts.fileSuffix ?? DEFAULT_FILE_SUFFIX;
    const exports = analysis.tables
      .map((t) => `export * from '${moduleSpecifier(t.tsName, fileSuffix, opts.importExtension)}';`)
      .join('\n');
    return exports + '\n';
  }
}

export default ArkTypeGenerator;

function buildHeader(h?: { enabled?: boolean; text?: string }) {
  if (h && h.enabled === false) return '';
  const text = h?.text?.trim();
  const lines = text
    ? text.split(/\r?\n/).map((l) => `// ${l}`)
    : [
        '// Generated by DRZL (@drzl/*)',
        "// Generated output is granted to you under your project's license.",
        '// You may use, copy, modify, and distribute without attribution.',
      ];
  return lines.join('\n') + '\n\n';
}
