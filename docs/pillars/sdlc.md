# SDLC management

Each ticket goes from the tracker to a shipped PR, and its issue moves with it: In Progress, In Review, Done.

## The issue follows the work

| What happens | The issue |
|---|---|
| the workspace is created | In Progress |
| `werkmeister pr open` opens the pull request | In Review |
| a reviewer asks for changes, or the pull request closes unmerged | back to In Progress |
| the pull request merges | stays In Review until the change ships |
| the change ships | Done |

A change ships when a release contains its merge. A project that releases on merge can say so, and then the merge itself is Done.

Each move adds a comment to the issue, so its history shows what happened and when. If your board uses other status names, map them in `config.yaml`: see [Issue status](../workspace-lifecycle.md#issue-status).

## One ticket, one workspace

A workspace holds a ticket's branch, its worktrees and the record of its run. Small tickets that belong together can share one workspace and one pull request, with a commit for each ticket. Their issues move together.

## Closing out

A workspace ends in one of two ways:

- **Shipped:** `werkmeister workspace close`, after a short post-mortem.
- **Abandoned:** `werkmeister workspace abandon "<reason>"`.

Both keep the run's record on its own git branch: the decisions, the spec, the reviews and the post-mortem. The code worktrees and containers go. See [Close out](../tasks/close-out.md).

## Related

- [Issue status](../workspace-lifecycle.md#issue-status)
- [Close-out](../workspace-lifecycle.md#close-out)
- [Issue trackers](../issue-trackers.md)
