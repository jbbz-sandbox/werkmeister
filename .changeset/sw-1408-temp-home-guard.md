---
"werkmeister": patch
---

`with-fixture-workspace --gate ws init …` no longer inits twice: the `ws` alias counts as init first, like `workspace init`. The usage hint now says `--gate` runs init itself instead of showing a `--gate workspace init …` example (SW-1408).
