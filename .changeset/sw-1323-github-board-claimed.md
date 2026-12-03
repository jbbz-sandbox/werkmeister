---
"werkmeister": patch
"werkmeister-core": patch
---

`werkmeister issue ready` on a GitHub Projects board no longer lists an issue another workspace claimed. A claim adds the `status: in progress` label but leaves the card in the board's ready column, so `/next-wave` on a second machine made a second workspace for it. The board's cards now keep their labels, and the list leaves out those with the project's `in_progress` or `in_review` label, as it already did without a board (SW-1323).
