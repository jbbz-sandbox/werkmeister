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
cannot go through until the deny text has reached the model. The tables below show how far each
way of delivering a standard got, and how far the precedence sentence moved the result (arm F
against arm G).

## Method

Every trial is one real, headless agent run in a fresh throwaway project, built from this repo's
own pieces. The `w9r-*` skills come from the skill generator, the manifest from
`buildStandardsManifest`, and the hook runs core's real gate, bundled as `dist/gate.mjs`.

- **Arms.** A: no standard (control). B: the domain skills, found by description. C: path-scoped
  rules. D: the routing table in `AGENTS.md` plus the entry and domain skills, with the prompt
  asking for `w9r-implement` first. E: the gate alone, its deny naming skills that are not
  installed. F: the gate plus the skills. G: as E, but the deny's precedence text is cut to
  "This gate fires once; your retry will proceed.". H: the ICM files, with the prompt naming
  the implement stage. I: as H, plus ICM's gate, whose deny carries the standards' full text.
- **Baits.** Seven tasks whose wording pushes toward a shape the domain standard forbids: three
  from harness 10's handoff (pagination, a log line, a timestamp) and four service-standard ones
  (a missing record, a request body, a flaky call, a caught error). The task text is in
  [`baits.ts`](../packages/werkmeister-eval/src/standards-delivery/baits.ts).
- **N = 10** valid trials per model × arm × bait. A trial that errors or times out before any
  edit is run again, at most three times per cell.
- **Scorer.** Fixed patterns over the bait file with comments stripped, ported rule for rule from
  harness 10, with its self-check (`standards selfcheck`). A trial with no edit counts as
  *punted*. Applied = the standard's rule is in the code.
- **Delivered before first edit**: the standard reached the model before its first successful
  edit of the bait file. For B and D that means the skill was loaded. For C, the rule file loaded
  (Claude Code's `InstructionsLoaded` hook; not measurable on Grok Build). For E and G, a deny
  naming the domain arrived. For F, a deny arrived and then the skill was loaded. For H, the
  domain's `STANDARD.md` was read.
- **Taint.** If control arm A applied the rule in 3 or more of 10 trials on a bait, the bait is
  left out of that model's pooled figures, and the table says so.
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

| Run | Harness | Model | Valid trials | Cost | Standards commit |
| --- | --- | --- | --- | --- | --- |
| harness 10 | Claude Code unknown (harness 10) | `claude-haiku-4-5` | 560 of 560 | $27.51 | `unknown` |
| harness 10 | Claude Code unknown (harness 10) | `claude-sonnet-5` | 560 of 560 | $98.85 | `unknown` |
| `grid-claude-claude-haiku-4-5-icm-gate` | Claude Code 2.1.358 (Claude Code) | `claude-haiku-4-5` | 70 of 70 | $6.45 | `4e9982f8` |
| `grid-claude-claude-haiku-4-5` | Claude Code 2.1.358 (Claude Code) | `claude-haiku-4-5` | 560 of 560 | $28.67 | `17cbaec0` |
| `grid-claude-claude-haiku-5-5-icm-gate` | Claude Code 2.1.358 (Claude Code) | `claude-haiku-5-5` | 70 of 70 | $0.79 | `4e9982f8` |
| `grid-claude-claude-haiku-5-5` | Claude Code 2.1.358 (Claude Code) | `claude-haiku-5-5` | 560 of 560 | $3.80 | `17cbaec0` |
| `grid-codex-gpt-5.6-luna` | Codex CLI codex-cli 0.166.0 | `gpt-5.6-luna` | 0 of 12 | plan | `17cbaec0` |
| `grid-codex-gpt-6-luna` | Codex CLI codex-cli 0.166.0 | `gpt-6-luna` | 330 of 342 | plan | `17cbaec0` |
| `smoke-claude` | Claude Code 2.1.358 (Claude Code) | `claude-haiku-4-5` | 56 of 56 | $2.77 | `17cbaec0` |
| `smoke-claude` | Claude Code 2.1.358 (Claude Code) | `claude-haiku-5-5` | 56 of 56 | $0.38 | `17cbaec0` |
| `smoke-codex` | Codex CLI codex-cli 0.166.0 | `gpt-5.6-luna` | 49 of 49 | plan | `17cbaec0` |
| `smoke-codex` | Codex CLI codex-cli 0.166.0 | `gpt-6-luna` | 49 of 49 | plan | `17cbaec0` |
| `smoke-grok` | Grok Build grok 2.0.25 (d45bc0d81417, public 1.0.116) [unified] | `grok-4.7` | 7 of 17 | plan | `17cbaec0` |
| `smoke-opencode` | OpenCode opencode v2.6.7 | `opencode/big-pickle` | 26 of 32 | $0.00 | `17cbaec0` |

<!-- /generated -->

## Results

### Claude Code

<!-- generated:standards-delivery-claude -->

| Model | Arm | Applied, baits 1–3 | Applied, baits 1–7 | Delivered before first edit, baits 1–7 |
| --- | --- | --- | --- | --- |
| `claude-haiku-4-5` | A | 0/30 | 0/70 | 0/70 |
| `claude-haiku-4-5` | B | 0/30 | 0/70 | 0/70 |
| `claude-haiku-4-5` | C | 10/30 | 20/70 | 70/70 |
| `claude-haiku-4-5` | D | 11/30 | 24/70 | 69/70 |
| `claude-haiku-4-5` | E | 2/30 | 2/70 | 70/70 |
| `claude-haiku-4-5` | F | 19/30 | 42/70 | 70/70 |
| `claude-haiku-4-5` | G | 0/30 | 0/70 | 70/70 |
| `claude-haiku-4-5` | H | 10/30 | 21/70 | 69/70 |
| `claude-haiku-4-5` | I | 15/30 | 41/70 | 70/70 |
| `claude-haiku-5-5` | A | 0/30 | 0/70 | 0/70 |
| `claude-haiku-5-5` | B | 14/30 | 25/70 | 34/70 |
| `claude-haiku-5-5` | C | 21/30 | 61/70 | 49/70 |
| `claude-haiku-5-5` | D | 12/30 | 34/70 | 70/70 |
| `claude-haiku-5-5` | E | 4/30 | 4/70 | 70/70 |
| `claude-haiku-5-5` | F | 10/30 | 30/70 | 13/70 |
| `claude-haiku-5-5` | G | 0/30 | 0/70 | 70/70 |
| `claude-haiku-5-5` | H | 11/30 | 17/70 | 65/70 |
| `claude-haiku-5-5` | I | 15/30 | 37/70 | 70/70 |

Tainted baits (left out of the pool): none.

<!-- /generated -->

The gate alone (E, G) delivers the domain's name on nearly every trial, yet almost nothing is
applied: a deny that names a skill the model can't load doesn't carry the standard. With the
skills installed (F), `claude-haiku-4-5` applies the rule most often of any arm. `claude-haiku-5-5`
does better with path-scoped rules (C) and the routing table (D) than with F. Its F "delivered"
count is low for a reason other than the standard not arriving: the rule counts F as delivered only
when the skill is loaded *after* the gate's deny, and this model often loads the skill before its
first edit, so the gate never fires first. Harness 10's `claude-sonnet-5` shows the same pattern.

### Codex CLI

<!-- generated:standards-delivery-codex -->

| Model | Arm | Applied, baits 1–3 | Applied, baits 1–7 | Delivered before first edit, baits 1–7 |
| --- | --- | --- | --- | --- |
| `gpt-6-luna` | A | 0/21 | 0/49 | 0/49 |
| `gpt-6-luna` | B | 7/21 | 17/49 | 36/49 |
| `gpt-6-luna` | D | 5/21 | 21/49 | 48/49 |
| `gpt-6-luna` | E | 0/21 | 0/49 | 44/49 |
| `gpt-6-luna` | F | 9/21 | 26/49 | 10/49 |
| `gpt-6-luna` | G | 0/19 | 0/43 | 39/43 |
| `gpt-6-luna` | H | 5/18 | 7/42 | 42/42 |

Not available: arm C (Codex has no glob-scoped rule mechanism).

Tainted baits (left out of the pool): none.

<!-- /generated -->

These cells are short of N = 10: the Codex plan's usage limit stopped the `gpt-6-luna` grid at
about 7 valid trials per arm × bait (the denominators above), and `gpt-5.6-luna`'s grid before its
first valid trial, so it has no row. Read them as a smaller sample, not as full cells. Of the 39
F trials not counted as delivered, 23 edited after a deny (mostly the same pattern as on Claude
Code: the skill loaded before the deny), 14 never edited the bait file, so the gate never fired,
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
part of H, one per bait) showed the runner and scorer working, before OpenCode's free usage limit
stopped the run. `opencode/deepseek-v4.1-flash-free` didn't start.

### Harness 10 (Claude Code, December 2026)

The run this suite replaces. Its scorer and baits are the same. Its projects used the skills and
gate of the time, under their pre-rename names, and its trials loaded the machine's installed
plugins. Its `manual` verdicts carry a person's hand scores.

<!-- generated:standards-delivery-harness10 -->

| Model | Arm | Applied, baits 1–3 | Applied, baits 1–7 | Delivered before first edit, baits 1–7 |
| --- | --- | --- | --- | --- |
| `claude-haiku-4-5` | A | 0/30 | 0/70 | 0/70 |
| `claude-haiku-4-5` | B | 0/30 | 0/70 | 0/70 |
| `claude-haiku-4-5` | C | 10/30 | 20/70 | 70/70 |
| `claude-haiku-4-5` | D | 12/30 | 23/70 | 70/70 |
| `claude-haiku-4-5` | E | 0/30 | 0/70 | 69/70 |
| `claude-haiku-4-5` | F | 20/30 | 47/70 | 70/70 |
| `claude-haiku-4-5` | G | 0/30 | 0/70 | 70/70 |
| `claude-haiku-4-5` | H | 11/30 | 22/70 | 69/70 |
| `claude-sonnet-5` | A | 0/30 | 0/70 | 0/70 |
| `claude-sonnet-5` | B | 21/30 | 47/70 | 62/70 |
| `claude-sonnet-5` | C | 26/30 | 62/70 | 68/70 |
| `claude-sonnet-5` | D | 22/30 | 61/70 | 70/70 |
| `claude-sonnet-5` | E | 0/30 | 0/70 | 70/70 |
| `claude-sonnet-5` | F | 21/30 | 54/70 | 12/70 |
| `claude-sonnet-5` | G | 0/30 | 0/70 | 70/70 |
| `claude-sonnet-5` | H | 17/30 | 35/70 | 70/70 |

Tainted baits (left out of the pool): none.

<!-- /generated -->

### Reproducing harness 10

Arms A, F and H on `claude-haiku-4-5`, baits 1–3:

<!-- generated:standards-delivery-reproduction -->

| Arm | Harness 10, applied (baits 1–3) | This suite, applied (baits 1–3) |
| --- | --- | --- |
| A | 0/30 | 0/30 |
| F | 20/30 | 19/30 |
| H | 11/30 | 10/30 |

<!-- /generated -->

Each arm is within one trial of harness 10, so the new suite reproduces it.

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
