---
'@drzl/generator-zod': patch
'@drzl/generator-valibot': patch
'@drzl/generator-arktype': patch
'@drzl/generator-typebox': patch
'@drzl/generator-effect': patch
---

Cap a buffer column at its byte budget. drizzle-orm 1.0.0-rc.6 builds MySQL's `blob`, `tinyblob`, `mediumblob` and `longblob` as buffer columns where 1.0.0-rc.4 built strings, and the budget the type carries (65535 bytes for a `blob`, 255 for a `tinyblob`) was enforced only on the string. MySQL refuses a longer value with "Data too long", and `drizzle-orm/zod` on rc.6 states no cap at all. The emitted schemas now refuse a `Uint8Array` past the budget, through `byteLength`, and TypeBox through its own `maxByteLength`.
