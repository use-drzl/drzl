---
'@drzl/generator-arktype': minor
---

Write ArkType schemas that mean the same thing on arktype 3 as on arktype 2

arktype 3.0.0 (2026-12-02) reads the same DSL differently in two places this generator relied on,
and both broke real output:

- A numeric literal is read only in the shortest form JavaScript prints it. The float32 edge of a
  `real` or a MySQL `float`, a 39-digit integer, threw at import, so every module with such a
  column was unloadable. A bound the DSL cannot spell now moves to a `.narrow`, the escape hatch
  the character caps and the bigint range already use, and a JavaScript literal reads it exactly.
- A bare `number` refuses both infinities, where arktype 2's took them. A column that stores them
  now names them, `number | number.Infinity | number.NegativeInfinity` beside any `NaN` branch, so
  a Postgres `real` and `double precision` keep accepting what the database hands back. An unbounded
  SQLite `real`, which the analysis leaves unstated and which stores both, keeps taking them too.

On arktype 2 the emitted text changes in those places and every verdict is the same: the four
validation generators' parity ledgers are unchanged, and the package's test suite runs every spec
against both majors. One difference is left to the library on purpose: a JSON column's flat union
takes a top-level `Infinity` on arktype 2 and refuses it on arktype 3, which is the right answer for
a column that cannot store one.
