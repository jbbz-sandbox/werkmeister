---
"werkmeister": minor
"werkmeister-core": minor
---

ICM workspaces get the standards gate: the first edit to a file a standard governs is denied once per session, with that standard's full text in the deny, and the retry goes through. The first deny also carries the universal standards. A repo's opt-outs are respected, and a subagent is gated apart from the main session. Compact and clear reset it. The generated build stages no longer ask to restate a rule beside each edit, and read only the standards for any code edit up front: the gate brings the others. New workspaces have it from `workspace init`, existing ones from the next `feature up`. `.werkmeister/standards.json` is now git-ignored in every workspace. `removeWorkspaceHooks` is gone from `werkmeister-core/hooks_gen`.
