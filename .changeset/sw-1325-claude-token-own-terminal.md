---
"werkmeister-core": patch
---

`with-temp-home --claude-token` with no token inside a Claude session (`CLAUDECODE` set) now also says to run it from your own terminal with `CLAUDE_CODE_OAUTH_TOKEN` exported, not with `!`: a `!` command runs in the agent's session, which has no token. The host-script hand-off in the ICM implement and exercise stages and in `werkmeister-context.md` says the same (SW-1325).
