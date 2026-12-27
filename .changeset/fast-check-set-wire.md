---
'@drzl/generator-fast-check': patch
---

Draw a CHECK set's members in the type the column's driver returns

`CHECK (code IN (1, 2))` on a `bigint({ mode: 'string' })` column emitted
`fc.constantFrom(1, 2)`, which drew numbers for a column whose rows carry the strings `'1'` and
`'2'`, and the module failed to typecheck against its own row type. On a `bigint({ mode: 'bigint' })`
column it drew numbers where the driver returns bigints. Members are now spelled for the column's
wire, `'1'` and `1n` respectively, the way the validation generators already spell them.

Found by typechecking the fast-check output for the gate's parity matrix, which nothing had done.
