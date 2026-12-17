One job: record one progress check per stand-up against the sprint goal, until the sprint closes. This stage repeats: each session adds one entry to the same file.

## Inputs
- Working (this run): `{{at:plan}}/output/sprint-plan.md`: must read `status: decided`
- Working (this run): `output/progress.md`: the entries so far, if any
- Working (this run): what the person tells you about today: done, next, blocked

## Do NOT load
Code worktrees, `{{at:refine}}/output/backlog.md` (the plan already holds the committed items).

## Process
1. If `output/progress.md` ends with `## Sprint closed`, stop: the sprint is over, and the review stage is next.
2. Ask the person for today's update if they haven't given it.
3. Append one entry headed `## YYYY-MM-DD` (today): done since the last entry, next, blockers (each with an owner), and points remaining on the committed items.
4. Compare points remaining with the days left. If the goal is at risk, say so in the entry and name the choice for the team (drop an item, swarm on a blocker). Scope changes need the product owner, and the tracker change is the person's step.
5. When the sprint's last day has passed, or the person says to close it, append a last line `## Sprint closed` with the date.

## Outputs
- `output/progress.md`: one dated entry per check-in, and at the end a `## Sprint closed` line

## Self-check
Each session: done when today's entry exists and every blocker has an owner. The stage: done when `progress.md` ends with `## Sprint closed`.

## Human check
A person reads each new entry. Blockers without an owner, or a goal at risk, get a decision at the stand-up, not later.
