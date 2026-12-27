---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1564: the generated review step says to run a review fix's new test before the fix, in the already-running container, or to write the test before starting the container. A container start can rebuild `dist/` with the fix in it, so the test then passes without having been seen to fail.
