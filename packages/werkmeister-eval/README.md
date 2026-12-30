# werkmeister-eval

Evaluation suites for werkmeister's context delivery, run against real agent CLIs. Private: it
is not published and nothing in werkmeister imports it.

Today it holds one suite, **standards delivery** (SW-1536). It measures whether a coding standard
reaches the model before its first governed edit, and whether the code then follows it, across
arms A–I, seven tasks ("baits") in two wordings, four harnesses and each harness's two cheapest models. It is the TypeScript
port of harness 10, plus arm I: the ICM files with ICM's own gate (SW-1535). Its trial projects are built from this repo's own `w9r-*` skills, standards
manifest and gate. Method and results: [Context engineering for code standards](../../docs/context-engineering-for-code-standards.md).

## Build

In the workspace container, with the repo installed:

```sh
pnpm --filter werkmeister-eval run build   # tsc + dist/standards.mjs, dist/gate.mjs, dist/gate-g.mjs
pnpm --filter werkmeister-eval run test
```

The three `dist/*.mjs` files are bundled whole, so they run on a host with no `node_modules`.

## Run (on the host, where the agent CLIs are logged in)

```sh
node dist/standards.mjs selfcheck                         # scorer cases + one project per harness × arm, no model call
node dist/standards.mjs preflight --harness claude        # versions, and the two models that answer
node dist/standards.mjs smoke --harness claude --cap-usd 5
node dist/standards.mjs grid --harness claude --model claude-haiku-4-5 --cap-usd 40
node dist/standards.mjs grid --harness codex --model gpt-5.6-luna --cap-trials 490
node dist/standards.mjs report                            # results/summary.json
```

Every `smoke` and `grid` needs a cap. `--cap-usd` stops before the trial that would take billed
spend, summed over every run DB, past the cap. `--cap-trials` stops when the run's DB holds that
many attempts, for harnesses on a plan, which report no cost. `--standards-dir` picks the standards tree
(default: the machine's, as `werkmeister standards check` prints it). `--arms` and `--baits` take a
subset, e.g. `--arms AF --baits 123`. `--kind plain` runs the wording that doesn't fight the standard
(default: `conflict`, which does), into a run DB of its own. For Claude's two Haiku models that DB already
holds the pilot's 5 trials per cell: a plain grid adds trials 6–10 to it, the runs table keeps showing the
pilot's harness version and standards commit, and the pilot's $6.33 counts towards `--cap-usd`. A run resumes: rerunning a command skips the cells that already
have their 10 valid trials.

After `report`, `pnpm run docs:gen` (in the container) rewrites the docs page's tables from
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
- `harness10/`: harness 10's results, scrubbed (see its README).
- `summary.json`: what the docs tables are rendered from.
