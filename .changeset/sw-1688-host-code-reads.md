---
"werkmeister": patch
---

ICM contracts and PR rules: before a run builds host code that reads or runs something in a folder a workspace can write, it lists what the workspace controls there and looks for a way that runs nothing in it. When two review rounds in a row find the same kind of problem in the same code, the run asks the person. The first review of a changed guard, hook or permission rule compares it with the base build.
