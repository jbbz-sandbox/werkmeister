## Description

Prints how full each session's context window got in the workspace you are in: its peak tokens and peak %, when it compacted, what filled it, and its size at each stage's end. It is what `werkmeister workspace close` writes to `context.md`, read before close-out and written to no file, so the post-mortem can use it. It reads the workspace's Claude Code transcripts and runs `claude -p /context` once per model for the window size, which takes no model turn. When that read fails, the peak % shows as `—` and a note says why. `--json` prints the same as JSON.

Each session's "Starting context" splits its first turn into memory, other tools, skills and plugins, Claude Code's own instructions and project files, and lists the largest items. The total is measured. The parts are estimates from text length (characters / 3), so compare them between runs rather than reading them as exact. "Not recorded" is the total minus the estimates: the account memory text, which the transcript leaves out, and the estimate error. `--json` lists every skill, tool and instruction file under `startingContext`. The section holds names and sizes, never the text. When the transcript lacks the records or their format has changed, it says "breakdown unavailable" (`null` in the JSON).

## Examples

```bash
werkmeister workspace context
werkmeister workspace context --json
```
