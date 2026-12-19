---
"werkmeister-core": patch
---

SW-1498: the generated ICM review step records each review round in `output/review.md` as soon as that round's fixes land (a `## Round N` section, status `proposed`), keeps the `| criterion | result | evidence |` table for the final round, and tells a session that finds earlier rounds to build on them instead of rerunning the review.
