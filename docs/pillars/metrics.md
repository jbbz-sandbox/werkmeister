# Metrics and self-improvement loops

Werkmeister records each run's timings and errors, so you can see where the time went and change what wasted it.

## What gets recorded

- **Timings:** when an issue started, each stage ended, a gate or test ran, CI finished, and a pull request opened, got reviewed, entered the merge queue, merged and shipped.
- **Waits:** how long an agent waited for your answer.
- **Escaped defects:** bugs linked in Jira to a ticket after it shipped. `werkmeister metrics rebuild` reads them.
- **Standards loaded:** for each Claude Code session, whether it loaded each coding standard before the first edit the standard covers, after it, or never. It also counts the edits made after a compaction, when the standard was no longer in view. Close-out reads this from the transcripts, so a workspace shows up once it is closed.
- **Errors:** what Werkmeister's own commands got wrong, as JSON lines.

Timings go to `~/.werkmeister/metrics/`, one file per month. Errors go to a log in the workspace and one for the machine: see [Logging](../logging.md).

## Where you read it

- **The dashboard:** the Flow tab shows where work waits now, and the Metrics tab shows trends.
- **An agent session:** ask for flow metrics, and the `metrics` and `metrics-trends` MCP tools answer. Ask how often each standard was loaded in time, and `metrics` answers from its `standards` counts.

If the monthly files are lost, `werkmeister metrics rebuild` fills them again from the record branches, GitHub and the transcripts still on disk.

## The loop

1. A run ends, and the post-mortem gathers what went wrong: failed gates, long waits, work done twice.
2. You and the agent agree on one change for each problem. It can be a rule, a check, a ticket or a fix.
3. The next runs start with that change in place, and the trends show whether it helped.

For the same numbers across a team, see [Team DORA metrics](../teams.md#team-dora-metrics).

## Related

- [Logging](../logging.md)
- [Dashboard](../surfaces/dashboard.md)
- [Close out](../tasks/close-out.md)
