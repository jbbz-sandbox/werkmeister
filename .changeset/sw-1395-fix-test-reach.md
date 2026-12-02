---
"werkmeister-core": patch
"werkmeister": patch
---

ICM bugfix fix stage, step 10: after editing a command's help text or docs, regenerate what the repo builds from them with its own docs command and run its docs check; before `pr gate --tests`, also run every test file that mocks or covers the touched command or module, not only the new test file (SW-1395).
