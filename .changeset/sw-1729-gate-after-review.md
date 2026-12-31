---
"werkmeister": patch
---

PR rules: after a push to an open PR, the session waits for the automated review of that commit before it reruns the gate's tests, so a finding no longer wastes a full run. When the PR gets no automated review it runs them right after the push. `pr push`, `pr autosquash`, `pr rebase` and the conflict wake say the same. When a review hasn't arrived after 20 minutes, it runs them anyway.
