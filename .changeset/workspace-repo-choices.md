---
"werkmeister": patch
---

`werkmeister machine setup` asks the workspace repo question with the configured repo listed first and preselected, labelled current. It then lists the workspace repos your GitHub login and orgs actually have, found by their README, whatever their name. Before, it offered a guessed `<owner>/sandbox-workspace` for each owner, preselected the first guess, and never showed a repo with another name. For an owner with no workspace repo, setup offers to create a private `werkmeister-workspace` with the workspace scaffold, and asks before creating it.
