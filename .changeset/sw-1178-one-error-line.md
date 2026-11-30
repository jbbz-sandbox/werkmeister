---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1178: a command that fails with a coded error writes one error line to the log, with the error's stack, instead of two. The reporter's `error()` takes `{ tee: false }` for a caller that has already logged the error.
