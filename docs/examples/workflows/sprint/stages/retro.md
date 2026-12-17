One job: turn the sprint into a few owned improvement actions, and write the brief the next sprint's workspace starts from.

## Inputs
- Working (this run): `{{at:review}}/output/review.md`
- Working (this run): `{{at:standup}}/output/progress.md`: blockers and how long they lasted
- Working (this run): `../../BRIEF.md`: the previous sprint's retro actions, if any
- Working (this run): what the team says went well and what didn't

## Do NOT load
Code worktrees, other teams' retros.

## Process
1. Check each of the previous retro's actions: done, not done, or dropped (with why).
2. Collect what went well and what didn't, from the team and from patterns in `progress.md` (repeated blockers, late carry-over).
3. Agree at most three actions, each with one owner and a date to check it. An action nobody owns is not an action.
4. Propose any change to the definition of done.
5. Write the metrics line: velocity, the number of carry-over items, and whether the goal was met.
6. Write a "Next sprint brief" block the person pastes into the next sprint's `BRIEF.md`: the carry-over items, the actions, the definition of done with its changes, and the velocity to plan against.

## Outputs
- `output/retro.md`: previous actions checked, went well, didn't, actions (owner, check date), definition-of-done changes, metrics line, next sprint brief

## Self-check
Done when every action has an owner and a check date, and the metrics line and the next sprint brief exist.

## Human check
The team reads `retro.md` and approves the actions and their owners.
