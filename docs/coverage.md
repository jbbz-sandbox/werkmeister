# Test coverage

Every werkmeister package measures its unit-test coverage with V8, through the `test:coverage` turbo task. CI reports it on each pull request. Plain `test` measures nothing and is unchanged.

## Run it

From a checkout, after `pnpm install`:

```bash
pnpm turbo run test:coverage                                 # every package, then the merged summary
pnpm --filter werkmeister-core run test:coverage             # one package
```

The core, CLI and MCP tests refuse a HOME that holds a real `~/.werkmeister`. On a machine with one, run them in a workspace container through its temp-HOME wrapper, as for `test`:

```bash
docker exec -w /app <feature>-werkmeister-core <workspace>/.werkmeister/bin/with-temp-home pnpm turbo run test:coverage
```

| Package | Measured with |
|---|---|
| `werkmeister` (`apps/cli`) | vitest's `@vitest/coverage-v8` (`vitest run --coverage`) |
| `werkmeister-core`, `werkmeister-mcp`, `werkmeister-ui`, `werkmeister-vscode`, `docs-site`, `werkmeister-dashboard` | [c8](https://github.com/bcoe/c8) around the package's own test command |

Both read V8's coverage and map it back to the `.ts` source through the source maps the build writes (`"sourceMap": true` in each emitting `tsconfig`). `docs-site` has no TypeScript: its hand-written `.mjs` is measured as is. [`scripts/coverage-run.mjs`](../scripts/coverage-run.mjs) runs each package's command and also records its test count and wall time.

## Where the reports land

| Path | Holds |
|---|---|
| `<package>/coverage/index.html` | the HTML report, per file and line |
| `<package>/coverage/lcov.info` | lcov, for an editor's coverage gutter |
| `<package>/coverage/coverage-summary.json` | istanbul's summary: lines, branches, functions, statements, per file and in total |
| `<package>/coverage/run.json` | `{ "tests", "duration_ms" }` of the run; `tests` is `null` when the runner prints no count (the dashboard's smoke scripts) |
| `coverage/summary.json`, `coverage/summary.md` | every package merged, with a total computed from the summed counts, written by [`scripts/coverage-summary.mjs`](../scripts/coverage-summary.mjs) |

All of them are git-ignored, and turbo never replays the task from its cache: a replayed run would report an old duration.

## In CI

The `coverage` job in [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) runs on every pull request and merge-queue run. It doesn't run on pushes to main: the merge-queue run of the same commit stands for main.

It runs the same tests as the `test` and `core-test` jobs a second time, with coverage on. That stays (SW-1610): the required jobs then don't wait for coverage, and an instrumented run is not what blocks a merge. Over 60 runs in December 2026, `coverage` took 230 s (median) against 205 s for `test` and 117 s for the slower `core-test` part. It finished after every required job in 38 of them, so waiting for it would add 13 s to the median run and 82 s to one in ten. Merging it into the required jobs would slow those to save only runner time.

- **Job summary**: the merged table, with each metric's change in points against the baseline. A package the baseline didn't have shows "(new)". A run with nothing to compare says there is no baseline.
- **Baseline**: the successful merge-queue run of the main commit the pull request was merged into for this run, or of the nearest earlier commit that has one. It is never a newer commit's run, so coverage that main gained since doesn't count as a drop. The step's log names the run and its commit. If GitHub can't be asked, there is no baseline.
- **PR comment**: the `coverage-comment` job posts the same table on the pull request and edits that one comment on each push. It is a job of its own because it needs a token that can write to pull requests, which the job running the tests should not hold. A pull request from a fork gets no comment, since its token is read-only. The comment starts with `<!-- werkmeister:quiet`, so `werkmeister pr watch` doesn't wake a session for it.
- **Artifacts**: `coverage-html` (every package's `coverage/` folder) and `coverage-summary` (`coverage/summary.json`, which later runs read as their baseline, and `coverage/summary.md`).
- **Drop check** (last step, pull requests only): compares each package's lines % with that same baseline. A package that fell by more than 1 point gets a `Coverage drop` error on the PR and fails the job, for example `werkmeister-core lines 84.9 % (was 86.21 %, -1.31 points, limit 1)`. A drop of exactly 1 point passes. A "(new)" package and a run with no baseline never fail. With nothing over the limit, the step's log says so.
- **Before the PR**: `werkmeister pr gate`, with or without `--tests`, makes the same comparison after its test rows and prints a `coverage` row. It warns and never fails. Its baseline is the nearest merge-queue run of a commit the branch already holds. Its limit is `coverage_check` in [`.werkmeister/services.yaml`](../.werkmeister/services.yaml): change it there and in `ci.yml` together.

A red `coverage` job doesn't block a merge, because it isn't a required check: `werkmeister pr watch` already wakes the session that opened the PR on any failing check, and waiting for `coverage` would hold most merge-queue runs longer. The drop check doesn't run in the merge queue, whose run is main's baseline and has no pull request to label.

To accept an expected drop (tests moved to another package, dead code with its tests removed), add the `coverage-drop-ok` label to the pull request and re-run the `coverage` job. The step reads the labels live, so a re-run sees a label added after the first run.

A re-run of an old job tests the same merge commit again, so it compares with the same main commit however far main has moved.

Why 1 point: over 240 merge-queue runs (2026-11-26 to 12-27), a package fell by more than 1 point twice, both times in a change that added dashboard UI code (-9.79 and -1.99). Every other fall was at most 0.24 points. Locally, `node scripts/coverage-summary.mjs --base <summary.json> --max-drop 1 [--fail]` runs the same check after `test:coverage`.

## On the website

<https://werkmeister.io/coverage/> has main's line-by-line report for every package, and the README badge shows its total lines %. The `docs-deploy` job builds both with [`scripts/coverage-site.mjs`](../scripts/coverage-site.mjs), from the `coverage-html` artifact of the last successful merge-queue run. They change when the docs site deploys (a release, or a docs-only merge), not on every merge. [shields.io](https://shields.io/badges/endpoint-badge) draws the badge from `coverage/badge.json`.

If the artifact can't be read, the docs still deploy, without the report, and the badge shows an error until the next deploy.

## In the metrics ledger

Each package's numbers become a `coverage` event in `~/.werkmeister/metrics/events-YYYY-MM.jsonl`, one per package per run: lines, branches, functions and statements %, the test count and duration, the measured commit, and `version` as `<package version>+<short sha>`. CI rows also carry `repo`, the GitHub `owner/name` measured: where two repos have a package of the same name, the Metrics tab and `metrics-trends` show each as `<owner>/<repo>/<package>` so neither hides the other. `source` says where the run happened:

| `source` | Written by |
|---|---|
| `gate` | `werkmeister pr gate`, for each `coverage/coverage-summary.json` its test rows wrote. werkmeister's own rows run `test:coverage`; a repo whose test command writes that file is read the same way |
| `ci-pr`, `ci-main` | `werkmeister metrics rebuild`, from the `coverage-summary` artifacts of the GitHub repos its PR files point at, through the `gh` login it already uses. A merge-queue run counts as main. Each run is read once |

At close-out, `coverage.json` on the record branch holds the coverage of each PR's changed files, from the reports newer than its last commit, with `notMeasured` listing changed source files no test loaded. With no such report, close-out writes no file.

Nothing to set up: after upgrading, the gate rows change with the repo's `services.yaml`, and the next `metrics rebuild` imports the CI runs still in GitHub's artifact retention.

## Limits

- Only files a test loads are counted. A source file no test imports doesn't appear in the report, rather than showing as 0 %.
- The CLI's BDD suite (`bdd/`) and the suites that need a real Docker daemon aren't measured.
- A server a test starts as a child process and stops with a signal reports nothing, for example the MCP server's `dist/main.js`. The code it runs counts only where a test imports it directly.
- c8 adds about a quarter to a suite's wall time (core: 121 s against 97 s, mean of three paired runs).
