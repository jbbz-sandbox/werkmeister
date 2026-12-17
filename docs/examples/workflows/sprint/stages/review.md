One job: judge each committed item against the definition of done, record the demo and the stakeholders' feedback, and work out velocity and carry-over.

## Inputs
- Working (this run): `{{at:plan}}/output/sprint-plan.md`: the goal and the committed items
- Working (this run): `{{at:standup}}/output/progress.md`: must end with `## Sprint closed`
- Working (this run): `{{at:refine}}/output/dod.md`
- Working (this run): the demo and the feedback, as the person tells them

## Do NOT load
Code worktrees, `{{at:refine}}/output/backlog.md` beyond the committed items.

## Process
1. For each committed item: `done` only if it meets every line of `dod.md`, otherwise `not done` with the line it misses. Partly done is not done.
2. Write the demo notes: what was shown, by whom, and what changed for users.
3. Record the stakeholders' feedback as it was given, each point marked new item, change to an existing item, or no action.
4. Say whether the sprint goal was met, in one line, with the reason.
5. List the carry-over: every `not done` item, with its points re-estimated for what is left.
6. Work out velocity: points `done` against points committed.

## Outputs
- `output/review.md`: item verdicts, demo notes, feedback, goal met (yes or no), carry-over, velocity

## Self-check
Done when every committed item has a verdict against `dod.md`, and the carry-over and velocity are filled in.

## Human check
The stakeholders and the product owner read `review.md` and correct a verdict or a feedback point.
