---
"werkmeister-core": patch
---

`with-fixture-workspace --gate --services <file>` adds repo `app`'s `packages/lib: lib` mapping when the file leaves it out, so `lib`'s test row runs instead of `no service maps to packages/lib/index.js` (SW-1341).
