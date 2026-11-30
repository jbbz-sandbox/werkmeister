---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1132: the CLI colours its output only on a terminal that shows colour (`NO_COLOR` turns it off there). Piped output, logs and agent transcripts get plain text unless `FORCE_COLOR` is set.
