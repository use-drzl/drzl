---
'@drzl/generator-effect': minor
'@drzl/validation-core': minor
'@drzl/cli': minor
---

Write Effect Schema for effect 4 as well as effect 3

effect 4.0.0 rewrote the Schema module, and the emitted schemas stopped compiling against it:
`Schema.int`, `Schema.between`, `Schema.greaterThanOrEqualTo`, `Schema.standardSchemaV1` and the
rest no longer exist, and a module that reached them threw on import. effect 4 is what
`npm install effect` serves today.

The generator now writes for the major the project has installed, read from the nearest
`node_modules/effect` above the output directory and then above the working directory, and for
effect 3 when neither has one, which is what it always wrote. `effectVersion: 3 | 4` on the
generator config chooses explicitly:

```ts
{ kind: 'effect', path: 'src/validators/effect', effectVersion: 4 }
```

The effect 4 output carries every constraint the effect 3 output does, in effect 4's spelling:
checks through `.check(...)`, `Schema.Literals([...])`, `Schema.Date` for a valid date,
`Schema.withDecodingDefault` for `applyDefaults`, and `Schema.toStandardSchemaV1` for the Standard
Schema wrapper. The package's test suite runs every behavioural spec against both majors. effect 3
output is byte-identical to what this version replaces.

`@drzl/validation-core` exports `installedVersion(name, anchors)`, which answers the question the
way the emitted ESM import will: by walking `node_modules` upwards, without the `NODE_PATH`
fallback CommonJS resolution adds and pnpm sets.
