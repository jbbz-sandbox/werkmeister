---
"werkmeister-core": patch
"werkmeister": patch
---

`with-temp-home --claude-token` with an empty token, run outside a Claude session, now says why: `CLAUDE_CODE_OAUTH_TOKEN` is empty in this process, and a zsh assignment without `export` does not reach it. It also gives the fix: check the copied token's length with `printf '%s' "$(pbpaste)" | wc -c`, then run `CLAUDE_CODE_OAUTH_TOKEN="$(pbpaste)" sh <script>` as one line. The host-script rule in the ICM stage contracts and `werkmeister-context.md` now gives the person those same two lines for a token probe, instead of a bare `sh <path>` with the token "exported" (SW-1392).
