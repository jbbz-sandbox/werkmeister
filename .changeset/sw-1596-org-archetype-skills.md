---
"werkmeister": minor
---

An archetype's `skills:` can name your organization's own skills, not only the ones that ship with werkmeister. Put each in `.werkmeister/skills/<name>/` in the repo that `overrides.standards_dir` points at, and `werkmeister workspace init` copies it into the workspaces whose services use that archetype. A name that also ships with werkmeister is an error that names both folders, and neither is copied. Init now removes a skill it copied once no archetype of the workspace lists it, even when its source is gone, and prints a `skills:` name it can't find as an error instead of a warning (SW-1596).
