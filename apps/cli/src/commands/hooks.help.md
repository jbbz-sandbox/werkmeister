## Description

The Claude Code hook entry points: `gate` (PreToolUse, per edit), `pr-guard` (inside a workspace, blocks `gh pr create`, `sed -i`, `perl -pi`, `cp`, `mv` and shell redirects into a code worktree, a `git checkout -- <path>` or `git restore <path>` that would overwrite uncommitted changes, and a `docker run` or `docker create` with the Docker socket) and `agent-state` (records the session's state on every tool call). The hooks a workspace installs call them; the `werkmeister` wrapper runs the same modules directly on a fast path. Run them by hand only to debug a hook.

## Examples

```bash
werkmeister internal gate
```
