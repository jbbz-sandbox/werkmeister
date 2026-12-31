---
"werkmeister": patch
"werkmeister-core": patch
---

SW-1736: `werkmeister pr push` on a PR held by `pr hold`, and `werkmeister pr hold --done` after a plain `git push`, now wait, for up to 60 seconds, until GitHub shows the pushed commit on the PR, then mark it ready. Before, they could mark the PR ready first, and the automated review of the fix was skipped. When GitHub doesn't show the commit in time, the PR stays a draft and the command prints how to mark it ready. The PR rules now say that a skipped review on a PR that is no longer a draft has to be started again.
