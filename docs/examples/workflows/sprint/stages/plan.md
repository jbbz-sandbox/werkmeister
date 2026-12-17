One job: propose the sprint goal and the sprint backlog that fits the team's capacity, for the team to commit to.

## Inputs
- Working (this run): `{{at:refine}}/output/backlog.md`: only `ready` items can be planned
- Working (this run): `{{at:refine}}/output/dod.md`
- Working (this run): `../../BRIEF.md`: capacity in points, sprint dates

## Do NOT load
Code worktrees, `deferred` items' tracker history.

## Process
1. Draft one sprint goal: a single sentence saying what the sprint achieves for users, not a list of items.
2. Pick the `ready` items that serve the goal, highest value first, until the next item would push the total past capacity. An item that doesn't serve the goal goes in only if capacity is left and the product owner wants it.
3. Write the forecast (committed points against capacity) and the known risks (dependencies, people away, items with soft estimates).
4. List the tracker changes the person makes to match (items into the sprint, the goal on the board) as their steps.

## Outputs
- `output/sprint-plan.md`, its first line `status: proposed`, then: the sprint goal, the sprint backlog (title, key, points per item), committed total and capacity, and risks

## Self-check
Done when the goal is one sentence, every committed item is `ready` in `backlog.md`, and committed points are at most the capacity.

## Human check
The team reads `sprint-plan.md`, edits the goal or the items, and changes `status: proposed` to `status: decided`. That flip is the team's commitment, and the stand-up stage waits for it.
