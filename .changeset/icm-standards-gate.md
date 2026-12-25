---
"werkmeister": minor
"werkmeister-core": minor
---

ICM workspaces get the standards gate: the first edit to a file a standard governs is denied once per session, with that standard's full text in the deny, and the retry goes through. Compact and clear reset it. New workspaces have it from `workspace init`, existing ones from the next `feature up`. `.werkmeister/standards.json` is now git-ignored in every workspace. `removeWorkspaceHooks` is gone from `werkmeister-core/hooks_gen`.
