---
"werkmeister": minor
---

The dashboard's Metrics tab draws a cumulative flow diagram: how many workspaces sat in each Flow column (working, ready, PR open, awaiting release, done) at the end of each day or week, as stacked areas, with each bucket's counts on hover (SW-1107). The `metrics-trends` MCP tool gives every row, and each `byVersion` entry, a `flow` field with those counts and an `abandoned` count. A merge in a repo that ships without a tag counts as done at the merge; `done` and `abandoned` count from the range's start.
