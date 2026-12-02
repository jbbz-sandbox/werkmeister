---
"werkmeister-core": patch
---

SW-1264: `pr gate` and `pr open` print a `still waiting …` or `still running …` line every minute while they wait on the capacity queue, Mac load or memory, or while a lint or test row runs, so a long wait no longer looks like a stall in a redirected log.
