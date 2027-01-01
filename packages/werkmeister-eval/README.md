# werkmeister-eval

Evaluation suites for werkmeister, run against real agent CLIs. Private: it is not published by itself. It holds two:

- **Agent runs** (SW-1491), in `src/agent/` and `suites/`: whole tickets, scored. The CLI bundles it as `werkmeister eval`. Method and scores: [Agent evals](../../docs/agent-evals.md).
- **Standards delivery** (SW-1536), the rest of this page. Nothing in werkmeister imports it.

An agent-run task is a folder in `suites/<suite>/`: `task.yaml` (its fields: `src/agent/suite.ts`), the start code in `repo/`, the tests the agent never sees in `hidden/`, and a `solution/` that the tests here check and the CLI doesn't ship. A replayed ticket (SW-1771) has only `task.yaml` and `hidden/`: its `replay` key names the repo and the commit to start from. [How to add one](../../docs/agent-evals.md#add-a-ticket).

Standards delivery measures whether a coding standard
reaches the model before its first governed edit, and whether the code then follows it, across
several ways of delivering it (the arms), four harnesses and each harness's two cheapest models. It began as the
TypeScript port of harness 10. Its trial projects are built from this repo's own `w9r-*` skills, standards
manifest and gate. Method and results: [Context engineering for code standards](../../docs/context-engineering-for-code-standards.md).

The tasks are not here: each standard ships its own eval cases in `<domain>/eval/<case>/` of the standards tree
(SW-1682). That tree's README describes a case, and `werkmeister standards check` validates them. The published tables number seven of them 1–7 ("baits"); `src/standards-delivery/tasks.ts` maps the numbers.

## Build

In the workspace container, with the repo installed:

```sh
pnpm --filter werkmeister-eval run build   # tsc + dist/standards.mjs, dist/gate.mjs, dist/gate-g.mjs
pnpm --filter werkmeister-eval run test
```

The three `dist/*.mjs` files are bundled whole, so they run on a host with no `node_modules`.

## Run (on the host, where the agent CLIs are logged in)

```sh
node dist/standards.mjs selfcheck                         # the tree's cases + one project per harness × arm, no model call
node dist/standards.mjs cases --standard service          # does this standard help? no standard, JIT and ICM side by side
node dist/standards.mjs preflight --harness claude        # versions, and the two models that answer
node dist/standards.mjs smoke --harness claude --cap-usd 5
node dist/standards.mjs grid --harness claude --model claude-haiku-4-5 --cap-usd 40
node dist/standards.mjs grid --harness codex --model gpt-5.6-luna --cap-trials 490
node dist/standards.mjs report                            # results/summary.json
```

### `cases`: one standard

`cases` runs every case of one standard in three arms: A (no standard), F (JIT: the gate and the skills) and
J (ICM). It prints a table of how many trials applied the rule. A row where the control already applied it in 30%
of trials or more is flagged, because it can't show an effect.

- **Arm J** is the project `werkmeister workspace init` generates for an ICM workspace, from the generator itself, at
  the implement stage. The standards are a copy without their `eval/` folders, which hold the answers.
- **Options:** `--kind plain` or `conflict` (default both), `--repeats` (default 3), `--model` (default
  `claude-haiku-5-5`), `--standards-dir`, `--harness`. `codex` and `grok` report no cost, so they need `--model` and
  `--cap-trials`. OpenCode can't run it: arms F and J have no gate there.
- **Cap:** `--cap-usd`, $2 by default, counts this run only. A trial starts only if $0.25 for it and for each running
  trial still fits, and Claude Code stops a trial at $0.25 itself. The exit code is 2 when a cap or invalid trials
  stopped the run.
- **Resuming:** rerun the command to go on. A changed standard, task or build starts fresh trials; a changed check only
  scores the saved code again.

### `smoke` and `grid`: the published tables

They run arms A–G. H and I, which used an ICM contract written by hand, no longer run; the reports keep their
saved trials. Every `smoke` and `grid` needs a cap. `--cap-usd` stops before the trial that would take billed
spend, summed over every run DB, past the cap. `--cap-trials` stops when the run's DB holds that
many attempts, for harnesses on a plan, which report no cost. `--standards-dir` picks the standards tree
(default: the machine's, as `werkmeister standards check` prints it). `--arms` and `--baits` take a
subset, e.g. `--arms AF --baits 123`. `--kind plain` runs the wording that doesn't fight the standard
(default: `conflict`, which does), into a run DB of its own. For Claude's two Haiku models that DB already
holds the pilot's 5 trials per cell: a plain grid adds trials 6–10 to it, the runs table keeps showing the
pilot's harness version and standards commit, and the pilot's $6.33 counts towards `--cap-usd`. A run resumes: rerunning a command skips the cells that already
have their 10 valid trials. Since SW-1682 a trial's project starts with its own task's seed file only, where the
saved ones also held the other tasks'.

`report` scores the saved code with the checks of the standards tree it is given. After `report`, `pnpm run docs:gen` (in the container) rewrites the docs page's tables from
`results/summary.json`, and `pnpm run docs:check` fails if they are stale.

## Results

`standards-delivery/results/`:

- `runs/<tag>.json`: one record per trial attempt (`smoke-<harness>`, `grid-<harness>-<model>`, with
  `plain-` after the first word for `--kind plain`), and `runs/preflight-<harness>.json`. `applied` is
  the verdict on the day of the run. `report` scores the saved `file_text` again, and uses
  `applied_final`, the hand score, only where the scorer still can't decide.
  The two `grid-plain-claude-*` files were run on 2026-12-29 by the pilot in
  [Evaluating the standards](../../docs/research/standards-evaluation.md) and imported here. `delivered_before_edit` is stored when a trial is recorded:
  `smoke-codex.json` predates the fix that counts every skill one command reads, so its arm D shows
  0 delivered where the grid, run after the fix, shows 48/49. Smoke runs are not in the tables.
- `runs/raw/`: each trial's stream, stderr, hook events and the harness's own session file. Git ignores
  it: it holds machine paths and is large.
- `cases/`: what `cases` writes, one `runs/cases-<standard>-<harness>-<model>-<key>.json` per set of trials, with
  its raw streams. Git ignores it, the tables don't read it, and nothing deletes it for you.
- `harness10/`: harness 10's results, scrubbed (see its README).
- `summary.json`: what the docs tables are rendered from.
