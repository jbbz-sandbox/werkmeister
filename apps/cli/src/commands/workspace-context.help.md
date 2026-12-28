## Description

Prints how full each session's context window got in the workspace you are in: its peak tokens and peak %, when it compacted, what filled it, and its size at each stage's end. It is what `werkmeister workspace close` writes to `context.md`, read before close-out and written to no file, so the post-mortem can use it. It reads the workspace's Claude Code transcripts and runs `claude -p /context` once per model for the window size, which takes no model turn. When that read fails, the peak % shows as `—` and a note says why. `--json` prints the same as JSON.

## Examples

```bash
werkmeister workspace context
werkmeister workspace context --json
```
