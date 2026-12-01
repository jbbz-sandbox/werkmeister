---
"werkmeister-core": patch
---

Finding a feature's workspace from its `.env` now reads the file through the shared `readEnvFile`, like every other `.env` reader, so a quoted or commented `FEATURE=` reads the same there as everywhere else (SW-1336).
