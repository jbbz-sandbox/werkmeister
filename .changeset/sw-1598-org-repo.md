---
"werkmeister": patch
"werkmeister-core": patch
---

SW-1598: `werkmeister registry sync` warns when the repo `overrides.standards_dir` names has a `.werkmeister/services.yaml` that it did not read, because the checkout is not directly under your repos folder. Before, its archetypes were missing without a word. The docs now describe that repo, the organization repo: its layout, what belongs in it, and which definition wins for each kind.
