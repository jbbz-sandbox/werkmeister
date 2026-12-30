# Standards-delivery experiments (harness 10 and 11)

Does the way a code standard reaches the agent change whether the agent follows it? Run 2026-12-22 and 2026-12-23 with real `claude -p` (CLI 2.1.356), each trial in a fresh throwaway project. A point-in-time record: names, paths and models are as they were then.

Every trial records two outcomes:

- **Delivered:** the standard reached the agent before its first successful edit.
- **Applied:** the code on disk follows the standard. Each task's wording nudges toward the wrong shape.

## Harness 10: applied, out of 70 (7 tasks × 10 trials)

| Arm | How the standard reaches the agent | Haiku 4.5 | Sonnet 5 |
|---|---|---|---|
| A | Not at all (control) | 0 | 0 |
| B | Skill the model picks by its description | 0 | 47 |
| C | `.claude/rules` file matched by path | 20 | 62 |
| D | `CLAUDE.md` routing table, and a prompt that invokes the entry skill | 23 | 61 |
| E | `PreToolUse` gate alone: a one-line summary plus "the standard takes precedence" | 0 | 0 |
| F | `PreToolUse` gate, with the skills it names installed | 47 | 54 |
| G | E without the precedence sentence | 0 | 0 |
| H | ICM stage contract pointing at the standards files | 22 | 35 |

What the table shows:

- **Delivered is not applied.** On Haiku, C and D delivered the standard in 70 of 70 trials and it was applied in 20 and 23.
- **A gate that only summarizes the standard did nothing** on either model (E and G). The body has to be reachable.
- **The highest-scoring arm differed by model:** F on Haiku, C and D on Sonnet. Seven tasks are too few to rank arms that score close together; the [results page](../../context-engineering-for-code-standards.md) gives intervals.
- **Descriptions alone** never triggered a skill load on Haiku; on Sonnet they did in 62 of 70.

Per-task rows, scoring, the hand-scored trials and all deviations are in [results/harness10.md](results/harness10.md). Read its Deviations before quoting a number: task 3's scoring rule is stricter than its wording, and arm F's "delivered" column reads low on Sonnet by definition.

## Harness 11: rules plus a gate, applied out of 30 (tasks 1–3 × 10 trials, Haiku 4.5 only)

| Arm | What it does | Applied | Not yet scored |
|---|---|---|---|
| R | Path-matched rules alone (harness 10's arm C again) | 10 | 0 |
| RG | Rules plus a gate that points at the rule already in context | 10 | 2 |
| GB | Gate alone, with the standard's full body in the deny message | 16 | 5 |

In all 90 trials the standard reached the agent before its first edit. Pointing back at a loaded rule did not raise the applied count over rules alone; putting the body in the deny message did. The 7 unscored trials are marked `manual` in `results/h11/harness11-main.json` and need a person to score them, so RG and GB may rise.

## Files

- `harness10_unified.py`, `harness11_rules_gate.py`, `gate11.py`: the harnesses and harness 11's gate. They are a record and do not run here: they import the old Python CLI, and they read earlier experiments from a sibling folder that is not in this repo.
- `results/harness10.json`, `results/h11/harness11-main.json`: every counted trial. Large; query them, don't read them whole.
- `results/files/`, `results/h11/files/`: the task's file after each trial. `results/files-all/`: every file harness 10's sessions changed.

"The handoff" in the report and the harness is the experiment's original design brief. It, the raw session streams and the run logs are not included. In harness 10's code and report, "bait" means task.
