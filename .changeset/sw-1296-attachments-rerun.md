---
"werkmeister": patch
"werkmeister-core": patch
---

`issue view --attachments <dir>` can rerun into the same folder: an attachment an earlier run saved as `<id>-name` is reported as already saved and not downloaded again, where the third run used to fail with EEXIST. A failed attachment is reported and the others are still saved; the command exits 1 after the loop (SW-1296).
