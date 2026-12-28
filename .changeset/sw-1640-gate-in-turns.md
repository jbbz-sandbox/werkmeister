---
"werkmeister": patch
"werkmeister-core": patch
---

SW-1640: `pr gate` and `pr open` finish when the services they start don't fit the budget together. The gate runs what fits, then stops the containers it started and starts the next service, so each row gets its turn. Before, it waited 30 minutes for room its own containers held and ended `retry later`, the same way every time. A service that can't fit beside containers that were already up fails at once, with what it needs, what the feature holds, the budget and the ways out; `feature up --service` says the same.
