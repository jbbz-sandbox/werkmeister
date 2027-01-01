---
"werkmeister": patch
---

Writing a field to a PR file or a decision note no longer fails, or drops other fields, when a value or comment in its frontmatter contains `---`. `werkmeister pr hold` and `werkmeister pr thread --ask` now keep `---` in your text instead of turning it into a dash.
