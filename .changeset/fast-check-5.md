---
'@drzl/generator-fast-check': patch
---

Import fast-check as a namespace, so the emitted arbitraries work with fast-check 5

fast-check 5.0.0 has no default export, and every emitted module began with
`import fc from 'fast-check'`, which failed to compile against it with TS1192. The modules now
begin with `import * as fc from 'fast-check'`, which works with fast-check 4 and 5, and they call
nothing else that changed between the two. The package's test suite runs against both majors.

fast-check 5 also made `fc.assert` and `fc.sample` asynchronous, so a property test written against
fast-check 4 needs to await them; the docs example now does.
