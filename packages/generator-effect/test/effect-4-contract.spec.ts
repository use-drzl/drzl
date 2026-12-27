/**
 * The facts about effect 4 itself that the generator's effect 4 dialect is built on.
 *
 * The same reason `effect-api-contract.spec.ts` exists for effect 3: each spelling in the `V4`
 * dialect is a claim about the library, and a claim in a comment is one nobody re-runs. Every test
 * here goes to the installed `effect-4` alias directly, never through anything the generator wrote.
 * Runs in the `effect-4` project only.
 */
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import * as Effect from 'effect-4/Effect';
import * as Exit from 'effect-4/Exit';
import * as Schema from 'effect-4/Schema';

const require_ = createRequire(import.meta.url);
const installed: string = require_('effect-4/package.json').version;

const accepts = (s: unknown, v: unknown) =>
  Exit.isSuccess(Schema.decodeUnknownExit(s as never)(v));

const message = (s: unknown, v: unknown): string => {
  try {
    Schema.decodeUnknownSync(s as never)(v);
    return '';
  } catch (e) {
    return String((e as Error).message);
  }
};

describe('the effect package under test', () => {
  it('is a 4.x release', () => {
    expect(installed.startsWith('4.')).toBe(true);
  });

  it('carries every name the effect 4 dialect emits', () => {
    const used = [
      'String',
      'Number',
      'Finite',
      'Int',
      'Boolean',
      'BigInt',
      'Date',
      'Uint8Array',
      'Array',
      'Struct',
      'Record',
      'Tuple',
      'Union',
      'Literal',
      'Literals',
      'NullOr',
      'Unknown',
      'Null',
      'optional',
      'suspend',
      'decodeTo',
      'makeFilter',
      'isPattern',
      'isUUID',
      'isGreaterThanOrEqualTo',
      'isGreaterThan',
      'isLessThanOrEqualTo',
      'isLessThan',
      'isGreaterThanOrEqualToBigInt',
      'isLessThanOrEqualToBigInt',
      'brand',
      'withDecodingDefault',
      'toStandardSchemaV1',
    ];
    const missing = used.filter((n) => !(n in Schema));
    expect(missing).toEqual([]);
  });
});

describe('the facts each effect 4 spelling rests on', () => {
  it('refuses to build a literal from an infinity, so the infinity branch is a predicate', () => {
    expect(() => Schema.Literal(Infinity)).toThrow(/finite/);
  });

  it('keeps Number and Finite apart on the non-finite values, as effect 3 does', () => {
    for (const v of [NaN, Infinity, -Infinity]) {
      expect(accepts(Schema.Number, v), String(v)).toBe(true);
      expect(accepts(Schema.Finite, v), String(v)).toBe(false);
    }
  });

  it('reads Schema.Date as a valid Date instance, which effect 3 needed ValidDateFromSelf for', () => {
    expect(accepts(Schema.Date, new Date('2020-01-01'))).toBe(true);
    expect(accepts(Schema.Date, new Date('nonsense'))).toBe(false);
    expect(accepts(Schema.Date, '2020-01-01')).toBe(false);
  });

  it('reports a filter by its `expected` annotation, the way effect 3 reports a description', () => {
    const positive = Schema.Number.check(
      Schema.makeFilter((v) => v > 0, { expected: 'a positive number' })
    );
    expect(message(positive, -1)).toContain('Expected a positive number');
    const described = Schema.Number.check(
      Schema.makeFilter((v) => v > 0, { description: 'a positive number' })
    );
    expect(message(described, -1)).not.toContain('a positive number');
  });

  it('still rebuilds a record, so the plain-object guard has to run before it', () => {
    const plain = Schema.makeFilter(
      (o: unknown) =>
        typeof o === 'object' &&
        o !== null &&
        !Array.isArray(o) &&
        [Object.prototype, null].includes(Object.getPrototypeOf(o)),
      { expected: 'a plain object' }
    );
    expect(accepts(Schema.Record(Schema.String, Schema.Unknown).check(plain as never), new Date())).toBe(
      true
    );
    const guardFirst = Schema.Unknown.check(plain).pipe(
      Schema.decodeTo(Schema.Record(Schema.String, Schema.Unknown))
    );
    expect(accepts(guardFirst, new Date())).toBe(false);
    expect(accepts(guardFirst, { a: [1] })).toBe(true);
  });

  it('accepts the nil uuid and an uppercase one through isUUID, as Schema.UUID did in effect 3', () => {
    const uuid = Schema.String.check(Schema.isUUID());
    expect(accepts(uuid, '00000000-0000-0000-0000-000000000000')).toBe(true);
    expect(accepts(uuid, 'A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11')).toBe(true);
    expect(accepts(uuid, 'not-a-uuid')).toBe(false);
  });

  it('fills a decoding default for a missing key and for undefined, and refuses null', () => {
    const s = Schema.Struct({
      country: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed('GB'))),
    });
    expect(Schema.decodeUnknownSync(s)({})).toEqual({ country: 'GB' });
    expect(Schema.decodeUnknownSync(s)({ country: undefined })).toEqual({ country: 'GB' });
    expect(accepts(s, { country: null })).toBe(false);
  });

  it('compares a literal with strict equality, so a bigint column spells its members as bigints', () => {
    const s = Schema.Literals([1n, 2n]);
    expect(accepts(s, 1n)).toBe(true);
    expect(accepts(s, 1)).toBe(false);
    expect(accepts(s, 3n)).toBe(false);
  });

  it('requires a key whose schema is Unknown, which effect 3 let go missing', () => {
    // The one place the two majors' output differs, found by the gate's differential over the
    // parity matrix: a column the analyzer cannot type emits `Schema.Unknown`, and effect 3 reads
    // a missing key as `undefined`, which Unknown accepts. effect 4 checks the key first.
    const s = Schema.Struct({ v: Schema.Unknown });
    expect(accepts(s, {})).toBe(false);
    expect(accepts(s, { v: undefined })).toBe(true);
    expect(accepts(Schema.Struct({ v: Schema.optional(Schema.Unknown) }), {})).toBe(true);
  });

  it('refuses a tuple of the wrong length in either direction', () => {
    const pair = Schema.Tuple([Schema.Number, Schema.Number]);
    expect(accepts(pair, [1, 2])).toBe(true);
    expect(accepts(pair, [1])).toBe(false);
    expect(accepts(pair, [1, 2, 3])).toBe(false);
  });
});
