---
"werkmeister-core": patch
"werkmeister": patch
---

SW-1584: the generated bugfix `01_reproduce` contract asks, when the fix adds persisted state, what the state is keyed to. The agent walks the state through three sequences before it proposes the decision, and gives each one that applies a test: a second item while the first holder still runs, a second holder after the first has expired, and an item that never clears.
