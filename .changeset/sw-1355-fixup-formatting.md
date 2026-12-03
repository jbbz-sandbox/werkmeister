---
"werkmeister": patch
"werkmeister-core": patch
---

Grouped PRs: the implement and propose stage contracts now say to run the repo's `Format:` command on a fixup's own files before committing it, so formatting stays in the commit that owns the lines. When `pr gate`'s revert-alone row fails only because a later commit reformatted a commit's lines (the conflict is whitespace only), it now says "formatting only" and names the two-fixup fix (SW-1355).
