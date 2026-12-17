One job: turn the brief's candidate items into a refined backlog the team can plan from, and settle the definition of done.

## Inputs
- Working (this run): `../../BRIEF.md`: the sprint's dates and length, the team and its capacity, the candidate items (text or tracker keys), and the previous sprint's definition of done and retro actions, if any
- Working (this run): `werkmeister issue view <key>` for each candidate given as a tracker key

## Do NOT load
Code worktrees, other workspaces, earlier sprints' workspaces (their hand-off comes in through `BRIEF.md`).

## Process
1. List every candidate from `BRIEF.md`. A tracker key is a reference: the tracker owns the item's status, owner and sprint. Read it, never change it from here.
2. For each candidate write: a title, the key if any, the outcome for the user in one sentence, acceptance criteria as a `- [ ]` list, and an estimate in points.
3. Mark each one `ready` (clear outcome, testable criteria, estimated, small enough for one sprint) or `deferred: <reason>` (too big: split it; unclear: name the question and who answers it).
4. Write the definition of done: start from the previous sprint's, apply the retro's agreed changes, and keep each line checkable (e.g. "reviewed by a second person", "released behind a flag").
5. List anything the person must change in the tracker (splits, new items) as steps for them; do not claim it is done.

## Outputs
- `output/backlog.md`: one section per candidate as above, `ready` items first
- `output/dod.md`: the definition of done, one checkable line each

## Self-check
Done when every candidate is `ready` or `deferred` with a reason, every `ready` item has criteria and an estimate, and `dod.md` exists.

## Human check
The product owner and team read `backlog.md` and `dod.md`, and correct estimates, criteria or the ready/deferred call.
