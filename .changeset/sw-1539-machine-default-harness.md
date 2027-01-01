---
"werkmeister": minor
"werkmeister-core": minor
---

`harness:` in `~/.werkmeister/config.yaml` picks the agent CLI for calls with no workspace: refining a prompt, filling the create form from an issue, `machine detect --assist` and PR reconcile. Claude Code stays the default. Codex can do all of them, and OpenCode all but PR reconcile. `machine setup` asks for it when Claude Code is not on PATH and another harness is. The Claude Agent SDK is now an optional dependency, so `npm install -g werkmeister --omit=optional` leaves it out. Values that `--assist` fills in are now marked `# inferred by --assist:` instead of `# inferred by Claude:` (SW-1539).
