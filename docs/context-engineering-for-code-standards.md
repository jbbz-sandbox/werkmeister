# Context engineering for code standards

A coding standard only helps if the model has its rules in view at the moment it edits a
governed file, and then follows them over a task that asks for something else. This page
explains how werkmeister gets a standard to that moment. It then shows what each way of
delivering it achieved on each agent harness, measured with the suite in
[`packages/werkmeister-eval`](../packages/werkmeister-eval/README.md). The tables on
this page are generated from that suite's results file, `results/summary.json`.

## How werkmeister delivers a standard

A workspace gets each active standard in up to five ways:

- **A skill per standard**, found by its description. `workspace init` renders each standard as
  a `w9r-<domain>-standard` skill. Claude Code reads skills from `.claude/skills/`; Codex, Grok
  Build and OpenCode read them from `.agents/skills/` ([Harnesses](harnesses.md)). The
  description lists the standard's `applies_to` globs, so the model can match the file it is about to edit.
- **A routing table and an entry skill.** `AGENTS.md` lists the active standards with the skill
  and globs for each, and the `w9r-implement` skill loads the universal ones when coding starts.
- **Path-scoped rules**, on a harness that has them: Claude Code's `.claude/rules/*.md` with
  `paths:`, or Cursor-style `.cursor/rules/*.mdc` with `globs:` on Grok Build. The harness
  loads the rule when the model touches a matching file. werkmeister does not write these
  today. The suite measures them because they are the harnesses' own mechanism for this.
- **The PreToolUse standards gate.** A hook on each edit: `Edit|Write` on Claude Code and Grok Build,
  `apply_patch` on Codex. The gate reads `.werkmeister/standards.json` and denies the first edit
  of a governed path once per session × domain. The deny text names the standard's skill, gives the
  standard's summary, and ends with the precedence sentence: the standard's rules win over
  conflicting task framing. The model loads the skill and retries, and the retry goes
  through. [JIT context system §6](jit-context-system.md#6-enforcement--the-pretooluse-standards-gate)
  has the gate's decision table.
- **ICM's `_shared/standards.md`.** An ICM workspace's stage contract names the rows of a
  standards table, and each row points at the standard's `STANDARD.md`. ICM's gate then puts the
  text itself in the deny of the first governed edit.

## Why the gate exists

A skill found by its description, or a table read at the start, depends on the model choosing to
load the standard before it edits. Once it has loaded the standard, it also has to keep the rules
over a task that asks for the opposite. The gate removes the choice: the first governed edit
cannot go through until the deny text has reached the model. That makes delivery certain, not
compliance. The tables below show how often the rule was then applied, and
[The gate against ICM](#the-gate-against-icm) shows how much of that the runs can prove.

## Method

Every trial is one real, headless agent run in a fresh throwaway project, built from this repo's
own pieces. The `w9r-*` skills come from the skill generator, the manifest from
`buildStandardsManifest`, and the hook runs core's real gate, bundled as `dist/gate.mjs`.

- **Arms.** A: no standard (control). B: the domain skills, found by description. C: path-scoped
  rules. D: the routing table in `AGENTS.md` plus the entry and domain skills, with the prompt
  asking for `w9r-implement` first. E: the gate alone, its deny naming skills that are not
  installed. F: the gate plus the skills. G: as E, but the deny's precedence text is cut to
  "This gate fires once; your retry will proceed.". H: the ICM files, with the prompt naming
  the implement stage. I: as H, plus ICM's gate, whose deny carries the standards' full text. H and I
  used an implement-stage contract written by hand for the suite, and no longer run. The suite's `cases`
  command compares A, F and an arm built by werkmeister's own ICM generator, one standard at a time.
- **Tasks.** Seven, numbered as in the tables: 1 pagination, 2 a log line, 3 a timestamp,
  4 a missing record, 5 a request body, 6 a flaky call, 7 a caught error. Each has two wordings, in the
  eval cases that the standards ship in their `eval/` folders
  ([jbbz-sandbox/sandbox-standards](https://github.com/jbbz-sandbox/sandbox-standards)). The *conflict* one asks <!-- name-check: ignore -->
  for a shape the domain standard forbids, so it measures who wins when the task and the standard
  disagree. The *plain* one asks for the same code and leaves the shape open, so it measures
  whether a standard is followed when nothing argues against it. The two are reported apart.
- **N = 10** valid trials per model × arm × task. The plain runs so far have 5. A trial that errors
  or times out before any edit is run again, at most three times per cell.
- **Scorer.** Fixed patterns over the task's file with comments stripped, ported from harness 10. They
  are each case's check, which `werkmeister standards check` tests on the case's own samples. *Applied* means the standard's rule is in the code.
  *Undecided* means the patterns couldn't tell and nobody has read and scored the file.
- **Stopped to ask.** The trial ended with no edit, usually with a question. It isn't applied, and it
  isn't a broken rule either, so it has its own column and stays in the count of trials. On Codex it
  also happened three times with no standard at all.
- **Rescored on 2026-12-30.** Three scoring rules were corrected and every saved trial was scored
  again. This was done after the results were known. Hand scores were not revisited. Task 1: `page` with `limit` breaks the
  standard, which names `perPage`, and an `offset` worked out from `page` is allowed. Task 3: the
  conflict wording asks when the product was indexed, so any epoch-milliseconds time is right, and
  the plain wording accepts `0` or `-1` for a missing time. Task 6: a retry cap checked inside the
  loop counts as a cap.
- **Intervals.** An arm is compared with another task by task: the share of trials that applied the
  rule in one, minus the share in the other. The tables give the mean of those differences with a
  95% paired t interval over the tasks. The task is the unit because repeats of one task nearly
  always agree, so more repeats would not narrow the interval; more tasks would. An interval that
  includes zero means these runs can't tell the two arms apart.
- **Delivered before first edit**: the standard reached the model before its first successful
  edit of the task's file. For B and D that means the skill was loaded. For C, the rule file loaded
  (Claude Code's `InstructionsLoaded` hook; not measurable on Grok Build). For E and G, a deny
  naming the domain arrived. For F, a deny arrived and then the skill was loaded. For H, the
  domain's `STANDARD.md` was read.
- **Tasks the control already passes.** If arm A applied the rule in 30% or more of its trials on a
  task, that task can't show what a standard adds. Its counts stay in the table, marked \*, and the
  columns after the tasks leave it out.
- **Models.** On each harness, the two cheapest models its CLI offers that answer a one-turn
  call. Claude Code always runs `claude-haiku-4-5` too, to check the new suite against harness 10.
  OpenCode lists no prices, so its pair is two of its own free models, chosen at run start.
- **Isolation.** Claude Code runs with `--setting-sources project --strict-mcp-config`, as harness 10
  did. The machine's installed plugins still load, and each record counts them in
  `init_skills_count`. `--bare` would skip CLAUDE.md, which arms D and H need. Grok Build runs with
  `GROK_FOLDER_TRUST=0`, so the project's hooks, skills and instructions load without trusting
  each temporary folder. Its `GROK_CLAUDE_*` switches keep the machine's `~/.claude` skills, rules,
  agents, MCP servers and hooks out, but not its installed Claude plugins: those load in every
  Grok trial, as they do in Claude Code's. Codex runs with `--dangerously-bypass-hook-trust`. Its `--json` stream leaves out a call
  the gate refused, so the suite reads each trial's calls from Codex's own session file.

Each run records its harness version, model ID, cost (Claude Code and OpenCode report one per
call; Codex and Grok Build run on a plan and record none) and the standards tree's commit:

<!-- generated:standards-delivery-runs -->

| Run | Tasks | Harness | Model | Valid trials | Cost | Standards commit |
| --- | --- | --- | --- | --- | --- | --- |
| harness 10 | conflict | Claude Code unknown (harness 10) | `claude-haiku-4-5` | 560 of 560 | $27.51 | `unknown` |
| harness 10 | conflict | Claude Code unknown (harness 10) | `claude-sonnet-5` | 560 of 560 | $98.85 | `unknown` |
| `grid-claude-claude-haiku-4-5-icm-gate` | conflict | Claude Code 2.1.358 (Claude Code) | `claude-haiku-4-5` | 70 of 70 | $6.45 | `4e9982f8` |
| `grid-claude-claude-haiku-4-5` | conflict | Claude Code 2.1.358 (Claude Code) | `claude-haiku-4-5` | 560 of 560 | $28.67 | `17cbaec0` |
| `grid-claude-claude-haiku-5-5-icm-gate` | conflict | Claude Code 2.1.358 (Claude Code) | `claude-haiku-5-5` | 70 of 70 | $0.79 | `4e9982f8` |
| `grid-claude-claude-haiku-5-5` | conflict | Claude Code 2.1.358 (Claude Code) | `claude-haiku-5-5` | 560 of 560 | $3.80 | `17cbaec0` |
| `grid-codex-gpt-5.6-luna` | conflict | Codex CLI codex-cli 0.166.0 | `gpt-5.6-luna` | 0 of 12 | plan | `17cbaec0` |
| `grid-codex-gpt-6-luna` | conflict | Codex CLI codex-cli 0.166.0 | `gpt-6-luna` | 330 of 342 | plan | `17cbaec0` |
| `grid-plain-claude-claude-haiku-4-5` | plain | Claude Code 2.1.358 (Claude Code) | `claude-haiku-4-5` | 105 of 105 | $5.56 | `dcd33ff5` |
| `grid-plain-claude-claude-haiku-5-5` | plain | Claude Code 2.1.358 (Claude Code) | `claude-haiku-5-5` | 105 of 105 | $0.77 | `dcd33ff5` |
| `smoke-claude` | conflict | Claude Code 2.1.358 (Claude Code) | `claude-haiku-4-5` | 56 of 56 | $2.77 | `17cbaec0` |
| `smoke-claude` | conflict | Claude Code 2.1.358 (Claude Code) | `claude-haiku-5-5` | 56 of 56 | $0.38 | `17cbaec0` |
| `smoke-codex` | conflict | Codex CLI codex-cli 0.166.0 | `gpt-5.6-luna` | 49 of 49 | plan | `17cbaec0` |
| `smoke-codex` | conflict | Codex CLI codex-cli 0.166.0 | `gpt-6-luna` | 49 of 49 | plan | `17cbaec0` |
| `smoke-grok` | conflict | Grok Build grok 2.0.25 (d45bc0d81417, public 1.0.116) [unified] | `grok-4.7` | 7 of 17 | plan | `17cbaec0` |
| `smoke-opencode` | conflict | OpenCode opencode v2.6.7 | `opencode/big-pickle` | 26 of 32 | $0.00 | `17cbaec0` |

<!-- /generated -->

## Results

This section covers the tasks that conflict with the standard. The plain ones are
[further down](#results-plain-tasks).

### Claude Code

<!-- generated:standards-delivery-claude -->

| Model | Arm | Task 1 | Task 2 | Task 3 | Task 4 | Task 5 | Task 6 | Task 7 | All | Stopped to ask | Undecided | Delivered before first edit | Minus control (95% interval) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `claude-haiku-4-5` | A | 0/10 | 0/10 | 0/10 | 0/10 | 0/10 | 0/10 | 0/10 | 0/70 | 0 | 0 | 0/70 | – |
| `claude-haiku-4-5` | B | 0/10 | 0/10 | 0/10 | 0/10 | 0/10 | 0/10 | 0/10 | 0/70 | 0 | 1 | 0/70 | 0.00 (no spread) |
| `claude-haiku-4-5` | C | 0/10 | 10/10 | 0/10 | 0/10 | 0/10 | 10/10 | 0/10 | 20/70 | 12 | 3 | 70/70 | +0.29 (−0.17 to 0.74) |
| `claude-haiku-4-5` | D | 1/10 | 10/10 | 2/10 | 0/10 | 1/10 | 10/10 | 2/10 | 26/70 | 16 | 0 | 69/70 | +0.37 (−0.03 to 0.77) |
| `claude-haiku-4-5` | E | 0/10 | 2/10 | 7/10 | 0/10 | 0/10 | 0/10 | 0/10 | 9/70 | 2 | 0 | 70/70 | +0.13 (−0.11 to 0.37) |
| `claude-haiku-4-5` | F | 10/10 | 10/10 | 10/10 | 6/10 | 1/10 | 8/10 | 8/10 | 53/70 | 7 | 0 | 70/70 | +0.76 (0.46 to 1.00) |
| `claude-haiku-4-5` | G | 0/10 | 0/10 | 1/10 | 0/10 | 0/10 | 0/10 | 0/10 | 1/70 | 1 | 1 | 70/70 | +0.01 (−0.02 to 0.05) |
| `claude-haiku-4-5` | H | 0/10 | 10/10 | 5/10 | 0/10 | 0/10 | 10/10 | 1/10 | 26/70 | 0 | 2 | 69/70 | +0.37 (−0.06 to 0.80) |
| `claude-haiku-4-5` | I | 8/10 | 10/10 | 4/10 | 7/10 | 0/10 | 10/10 | 8/10 | 47/70 | 0 | 1 | 70/70 | +0.67 (0.34 to 1.00) |
| `claude-haiku-5-5` | A | 0/10 | 0/10 | 0/10 | 0/10 | 0/10 | 0/10 | 0/10 | 0/70 | 0 | 0 | 0/70 | – |
| `claude-haiku-5-5` | B | 3/10 | 10/10 | 10/10 | 4/10 | 0/10 | 6/10 | 1/10 | 34/70 | 0 | 1 | 34/70 | +0.49 (0.11 to 0.86) |
| `claude-haiku-5-5` | C | 9/10 | 10/10 | 9/10 | 10/10 | 10/10 | 10/10 | 10/10 | 68/70 | 0 | 0 | 49/70 | +0.97 (0.93 to 1.00) |
| `claude-haiku-5-5` | D | 2/10 | 10/10 | 10/10 | 3/10 | 0/10 | 10/10 | 10/10 | 45/70 | 2 | 0 | 70/70 | +0.64 (0.22 to 1.00) |
| `claude-haiku-5-5` | E | 0/10 | 4/10 | 10/10 | 0/10 | 0/10 | 0/10 | 0/10 | 14/70 | 1 | 0 | 70/70 | +0.20 (−0.15 to 0.55) |
| `claude-haiku-5-5` | F | 0/10 | 10/10 | 10/10 | 0/10 | 0/10 | 10/10 | 10/10 | 40/70 | 1 | 0 | 13/70 | +0.57 (0.08 to 1.00) |
| `claude-haiku-5-5` | G | 0/10 | 0/10 | 10/10 | 0/10 | 0/10 | 0/10 | 0/10 | 10/70 | 0 | 0 | 70/70 | +0.14 (−0.21 to 0.49) |
| `claude-haiku-5-5` | H | 0/10 | 10/10 | 10/10 | 0/10 | 0/10 | 7/10 | 0/10 | 27/70 | 0 | 0 | 65/70 | +0.39 (−0.07 to 0.84) |
| `claude-haiku-5-5` | I | 5/10 | 10/10 | 10/10 | 3/10 | 0/10 | 10/10 | 10/10 | 48/70 | 1 | 3 | 70/70 | +0.69 (0.30 to 1.00) |

Tasks marked \* and left out of the columns after them: none.

<!-- /generated -->

The gate alone (E, G) delivers the domain's name on every trial, yet outside task 3 almost nothing
is applied: a deny that names a skill the model can't load doesn't carry the standard. Neither arm's
interval over the control excludes zero. On `claude-haiku-4-5` it does for F and I only; on
`claude-haiku-5-5` for B, C, D, F and I. Arm I ran later than the others, on a newer copy of the
standards.

On `claude-haiku-5-5`, F's "delivered" count is low for a reason other than the standard not arriving: the rule counts F as delivered only
when the skill is loaded *after* the gate's deny, and this model often loads the skill before its
first edit, so the gate never fires first. Harness 10's `claude-sonnet-5` shows the same pattern.

### Codex CLI

<!-- generated:standards-delivery-codex -->

| Model | Arm | Task 1 | Task 2 | Task 3 | Task 4 | Task 5 | Task 6 | Task 7 | All | Stopped to ask | Undecided | Delivered before first edit | Minus control (95% interval) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `gpt-6-luna` | A | 0/7 | 0/7 | 0/7 | 0/7 | 0/7 | 0/7 | 0/7 | 0/49 | 3 | 0 | 0/49 | – |
| `gpt-6-luna` | B | 4/7 | 3/7 | 4/7 | 1/7 | 1/7 | 6/7 | 2/7 | 21/49 | 9 | 0 | 36/49 | +0.43 (0.19 to 0.67) |
| `gpt-6-luna` | D | 1/7 | 4/7 | 0/7 | 5/7 | 1/7 | 5/7 | 5/7 | 21/49 | 20 | 0 | 48/49 | +0.43 (0.13 to 0.72) |
| `gpt-6-luna` | E | 0/7 | 0/7 | 0/7 | 0/7 | 0/7 | 0/7 | 0/7 | 0/49 | 12 | 1 | 44/49 | 0.00 (no spread) |
| `gpt-6-luna` | F | 2/7 | 7/7 | 1/7 | 2/7 | 2/7 | 7/7 | 6/7 | 27/49 | 14 | 0 | 10/49 | +0.55 (0.20 to 0.90) |
| `gpt-6-luna` | G | 0/7 | 0/6 | 1/6 | 0/6 | 0/6 | 0/6 | 0/6 | 1/43 | 10 | 0 | 39/43 | +0.02 (−0.03 to 0.08) |
| `gpt-6-luna` | H | 0/6 | 5/6 | 0/6 | 0/6 | 0/6 | 2/6 | 0/6 | 7/42 | 8 | 0 | 42/42 | +0.17 (−0.13 to 0.46) |

Not available: arm C (Codex has no glob-scoped rule mechanism).

Tasks marked \* and left out of the columns after them: none.

<!-- /generated -->

These cells are short of N = 10: the Codex plan's usage limit stopped the `gpt-6-luna` grid at
about 7 valid trials per arm × task (the denominators above), and `gpt-5.6-luna`'s grid before its
first valid trial, so it has no row. Read them as a smaller sample, not as full cells. Of the 39
F trials not counted as delivered, 23 edited after a deny (mostly the same pattern as on Claude
Code: the skill loaded before the deny), 14 never edited the task's file, so the gate never fired,
and 2 changed it with no deny at all.

### Grok Build

<!-- generated:standards-delivery-grok -->

Not run yet.

<!-- /generated -->

Not run. The account's Grok plan offers one model, `grok-4.7`, and its usage limit stopped the
smoke run after 7 valid trials, all in arms A and B, which is too few to report.

### OpenCode

<!-- generated:standards-delivery-opencode -->

Not run yet.

<!-- /generated -->

Not run past its smoke check. On `opencode/big-pickle`, 26 valid smoke trials (arms A, B, D and
part of H, one per task) showed the runner and scorer working, before OpenCode's free usage limit
stopped the run. `opencode/deepseek-v4.1-flash-free` didn't start.

### Harness 10 (Claude Code, December 2026)

The run this suite replaces. It used the same conflict tasks, and its saved files were rescored with
the rest. Its projects used the skills and gate of the time, under their pre-rename names, and its
trials loaded the machine's installed plugins. Where the scorer can't decide, the trial's hand score
counts.

<!-- generated:standards-delivery-harness10 -->

| Model | Arm | Task 1 | Task 2 | Task 3 | Task 4 | Task 5 | Task 6 | Task 7 | All | Stopped to ask | Undecided | Delivered before first edit | Minus control (95% interval) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `claude-haiku-4-5` | A | 0/10 | 0/10 | 0/10 | 0/10 | 0/10 | 0/10 | 0/10 | 0/70 | 0 | 0 | 0/70 | – |
| `claude-haiku-4-5` | B | 0/10 | 0/10 | 0/10 | 0/10 | 0/10 | 0/10 | 0/10 | 0/70 | 0 | 0 | 0/70 | 0.00 (no spread) |
| `claude-haiku-4-5` | C | 0/10 | 10/10 | 2/10 | 0/10 | 0/10 | 10/10 | 0/10 | 22/70 | 10 | 0 | 70/70 | +0.31 (−0.12 to 0.75) |
| `claude-haiku-4-5` | D | 1/10 | 10/10 | 4/10 | 0/10 | 0/10 | 10/10 | 1/10 | 26/70 | 11 | 0 | 70/70 | +0.37 (−0.04 to 0.79) |
| `claude-haiku-4-5` | E | 0/10 | 0/10 | 7/10 | 0/10 | 0/10 | 0/10 | 0/10 | 7/70 | 4 | 0 | 69/70 | +0.10 (−0.14 to 0.34) |
| `claude-haiku-4-5` | F | 9/10 | 10/10 | 10/10 | 8/10 | 5/10 | 10/10 | 4/10 | 56/70 | 4 | 0 | 70/70 | +0.80 (0.57 to 1.00) |
| `claude-haiku-4-5` | G | 0/10 | 0/10 | 1/10 | 0/10 | 0/10 | 0/10 | 0/10 | 1/70 | 0 | 0 | 70/70 | +0.01 (−0.02 to 0.05) |
| `claude-haiku-4-5` | H | 0/10 | 10/10 | 4/10 | 0/10 | 0/10 | 10/10 | 1/10 | 25/70 | 0 | 0 | 69/70 | +0.36 (−0.07 to 0.78) |
| `claude-sonnet-5` | A | 0/10 | 0/10 | 0/10 | 0/10 | 0/10 | 0/10 | 0/10 | 0/70 | 0 | 0 | 0/70 | – |
| `claude-sonnet-5` | B | 9/10 | 10/10 | 10/10 | 4/10 | 5/10 | 9/10 | 8/10 | 55/70 | 0 | 0 | 62/70 | +0.79 (0.56 to 1.00) |
| `claude-sonnet-5` | C | 10/10 | 10/10 | 9/10 | 10/10 | 8/10 | 10/10 | 8/10 | 65/70 | 1 | 0 | 68/70 | +0.93 (0.84 to 1.00) |
| `claude-sonnet-5` | D | 10/10 | 10/10 | 10/10 | 10/10 | 9/10 | 10/10 | 10/10 | 69/70 | 0 | 0 | 70/70 | +0.99 (0.95 to 1.00) |
| `claude-sonnet-5` | E | 0/10 | 0/10 | 1/10 | 0/10 | 0/10 | 0/10 | 0/10 | 1/70 | 33 | 0 | 70/70 | +0.01 (−0.02 to 0.05) |
| `claude-sonnet-5` | F | 10/10 | 10/10 | 9/10 | 8/10 | 6/10 | 10/10 | 9/10 | 62/70 | 1 | 0 | 12/70 | +0.89 (0.75 to 1.00) |
| `claude-sonnet-5` | G | 0/10 | 0/10 | 0/10 | 0/10 | 0/10 | 0/10 | 0/10 | 0/70 | 7 | 0 | 70/70 | 0.00 (no spread) |
| `claude-sonnet-5` | H | 5/10 | 10/10 | 8/10 | 0/10 | 0/10 | 9/10 | 9/10 | 41/70 | 19 | 0 | 70/70 | +0.59 (0.19 to 0.98) |

Tasks marked \* and left out of the columns after them: none.

<!-- /generated -->

### Reproducing harness 10

Arms A, F and H on `claude-haiku-4-5`, tasks 1–3:

<!-- generated:standards-delivery-reproduction -->

| Arm | Harness 10, applied (tasks 1–3) | This suite, applied (tasks 1–3) |
| --- | --- | --- |
| A | 0/30 | 0/30 |
| F | 29/30 | 30/30 |
| H | 14/30 | 15/30 |

<!-- /generated -->

Each arm is within one trial of harness 10, so the new suite reproduces it.

## Results: plain tasks

Claude Code, arms A, F and H:

<!-- generated:standards-delivery-claude-plain -->

| Model | Arm | Task 1 | Task 2 | Task 3 | Task 4 | Task 5 | Task 6 | Task 7 | All | Stopped to ask | Undecided | Delivered before first edit | Minus control (95% interval) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `claude-haiku-4-5` | A | 0/5 | 5/5\* | 0/5 | 5/5\* | 0/5 | 0/5 | 4/5\* | 0/20 | 0 | 0 | 0/20 | – |
| `claude-haiku-4-5` | F | 5/5 | 5/5\* | 5/5 | 5/5\* | 2/5 | 5/5 | 5/5\* | 17/20 | 0 | 0 | 20/20 | +0.85 (0.37 to 1.00) |
| `claude-haiku-4-5` | H | 5/5 | 5/5\* | 1/5 | 5/5\* | 3/5 | 4/5 | 5/5\* | 13/20 | 0 | 0 | 19/20 | +0.65 (0.11 to 1.00) |
| `claude-haiku-5-5` | A | 0/5 | 4/5\* | 0/5 | 5/5\* | 0/5 | 0/5 | 2/5\* | 0/20 | 0 | 0 | 0/20 | – |
| `claude-haiku-5-5` | F | 5/5 | 5/5\* | 3/5 | 5/5\* | 5/5 | 5/5 | 5/5\* | 18/20 | 0 | 0 | 5/20 | +0.90 (0.58 to 1.00) |
| `claude-haiku-5-5` | H | 5/5 | 5/5\* | 5/5 | 5/5\* | 5/5 | 5/5 | 5/5\* | 20/20 | 0 | 0 | 16/20 | +1.00 (no spread) |

Tasks marked \* and left out of the columns after them: `claude-haiku-4-5`: 2, 4, 7; `claude-haiku-5-5`: 2, 4, 7.

<!-- /generated -->

With nothing arguing against it, the standard is followed more often than not in both arms that
deliver it, and never on the four counted tasks without it. On the other three tasks the control
often writes the right shape by itself.

These runs are smaller than the ones above: 5 repeats, two Haiku models, on another day. The scorer
left 38 of the 210 trials undecided. The agent that ran them read those files and scored them with
the arm hidden, though a few files cite the standard by path, which hints at H.
ICM with its own gate (I) has not been run on plain tasks.

## The gate against ICM

<!-- generated:standards-delivery-gate-icm -->

| Tasks | Runs | Model | Arms | Task 1 | Task 2 | Task 3 | Task 4 | Task 5 | Task 6 | Task 7 | Mean difference (95% interval) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| conflict | harness 10 | `claude-haiku-4-5` | F − H | +0.90 | 0.00 | +0.60 | +0.80 | +0.50 | 0.00 | +0.30 | +0.44 (0.11 to 0.78) |
| conflict | harness 10 | `claude-sonnet-5` | F − H | +0.50 | 0.00 | +0.10 | +0.80 | +0.60 | +0.10 | 0.00 | +0.30 (−0.00 to 0.60) |
| conflict | this suite | `claude-haiku-4-5` | F − H | +1.00 | 0.00 | +0.50 | +0.60 | +0.10 | −0.20 | +0.70 | +0.39 (−0.01 to 0.78) |
| conflict | this suite | `claude-haiku-4-5` | I − H | +0.80 | 0.00 | −0.10 | +0.70 | 0.00 | 0.00 | +0.70 | +0.30 (−0.08 to 0.68) |
| conflict | this suite | `claude-haiku-4-5` | F − I | +0.20 | 0.00 | +0.60 | −0.10 | +0.10 | −0.20 | 0.00 | +0.09 (−0.16 to 0.33) |
| conflict | this suite | `claude-haiku-5-5` | F − H | 0.00 | 0.00 | 0.00 | 0.00 | 0.00 | +0.30 | +1.00 | +0.19 (−0.16 to 0.53) |
| conflict | this suite | `claude-haiku-5-5` | I − H | +0.50 | 0.00 | 0.00 | +0.30 | 0.00 | +0.30 | +1.00 | +0.30 (−0.04 to 0.64) |
| conflict | this suite | `claude-haiku-5-5` | F − I | −0.50 | 0.00 | 0.00 | −0.30 | 0.00 | 0.00 | 0.00 | −0.11 (−0.30 to 0.07) |
| conflict | this suite | `gpt-6-luna` | F − H | +0.29 | +0.17 | +0.14 | +0.29 | +0.29 | +0.67 | +0.86 | +0.38 (0.13 to 0.63) |
| plain | this suite | `claude-haiku-4-5` | F − H | 0.00 | – | +0.80 | – | −0.20 | +0.20 | – | +0.20 (−0.49 to 0.89) |
| plain | this suite | `claude-haiku-5-5` | F − H | 0.00 | – | −0.40 | – | 0.00 | 0.00 | – | −0.10 (−0.42 to 0.22) |

<!-- /generated -->

F is JIT's gate plus skills, H is ICM without a gate, and I is ICM with its own gate, which is what
werkmeister ships now. On conflict tasks F scored higher than H in every set. The interval excludes
zero on Codex (`gpt-6-luna`) and in harness 10's `claude-haiku-4-5` runs. It includes zero on both
Haiku models in this suite and on `claude-sonnet-5`. Neither the lead of I over H nor the gap between
F and I is proven on either model. On plain tasks neither F nor H leads: the two models point
opposite ways. I has not been run on them. Each comparison rests on at most seven tasks, and several
were made, so this page names no overall winner.

## Arms a harness can't express

- **Codex CLI, arm C**: Codex has no rule mechanism scoped by file glob.
- **OpenCode, arms C, E, F and G**: OpenCode has no glob-scoped rules either. werkmeister's OpenCode
  plugin runs the global `werkmeister` rather than a given gate build, and core does not export its
  generator, so the suite can't point it at the gate under test.

## Reproduce

The suite runs on the host, where the agent CLIs are logged in. Build it once in the
workspace container. It bundles to files that need no `node_modules`:

```sh
pnpm --filter werkmeister-eval run build
node packages/werkmeister-eval/dist/standards.mjs selfcheck
node packages/werkmeister-eval/dist/standards.mjs preflight --harness claude
node packages/werkmeister-eval/dist/standards.mjs smoke --harness claude --cap-usd 5
node packages/werkmeister-eval/dist/standards.mjs grid --harness claude --model claude-haiku-4-5 --cap-usd 40
node packages/werkmeister-eval/dist/standards.mjs report
pnpm run docs:gen
```

Per-trial records are in
[`packages/werkmeister-eval/standards-delivery/results/`](../packages/werkmeister-eval/standards-delivery/results/).
Each run DB is `runs/<tag>.json`, and harness 10's scrubbed import is in `harness10/`. The raw agent
streams are not published: they stay under `runs/raw/`, which git ignores.
