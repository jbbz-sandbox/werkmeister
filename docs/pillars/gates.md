# Human-in-the-loop gates

Agents run on their own and stop at a gate where the call is a person's: what to build, whether it's right, and when it ships.

## Where a run stops

A feature run has four stages, and each one ends at a gate:

| Stage | What the agent writes | What you decide |
|---|---|---|
| Research | `decisions.md`: each open question with a recommended answer | what to build |
| Spec | `spec.md`: the files, the tests and the acceptance criteria | how to build it |
| Implement | the code, its tests and `review.md` | whether it's right |
| Propose | one PR file per repo | whether to open the pull request |

An open item reads `status: proposed`. The agent asks you about it, and your answer turns it to `decided` or `approved`. The next stage starts from that file, so a decision isn't asked twice.

Other work types have their own stages: see [ICM workflows and stages](../icm-workflows.md).

## Runs that don't wait at every stage

An autonomous workspace checks its own work at each stage and carries on. It still stops for a question only a person can answer. What it decided for you is listed in the pull request, where you review it.

## The last gate: the pull request

`werkmeister pr gate` runs the repo's checks and shows what fails. It changes nothing. `werkmeister pr open` runs the same checks again, then pushes the branch and opens the pull request. It refuses while a check fails or the PR file isn't approved.

Merging stays with you and your team's review rules.

## What holds an agent to the gate

- The PR guard refuses other ways to open a pull request, such as `gh pr create`, and points the agent at `werkmeister pr open`.
- In Claude Code, the Stop guard keeps an agent from ending its turn with a question it never asked you.

These are guardrails for a cooperative agent, not a security boundary: see [Guardrails](../guardrails.md).

## Related

- [The gate](../workspace-lifecycle.md#the-gate)
- [The PR guard](../workspace-lifecycle.md#the-pr-guard)
- [Agent workflows](workflows.md)
