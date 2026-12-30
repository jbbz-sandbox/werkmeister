# ICM workflows and stages

ICM is the [Interpretable Context Methodology](https://github.com/RinDig/Interpretable-Context-Methodology) by Jake Van Clief: the folder structure is the agent's architecture. In Werkmeister it is the `icm` context strategy ([Words](workspace-lifecycle.md#words)).

A workspace is a folder of numbered stages, `stages/NN_<name>/`. Each stage holds `CONTEXT.md`, its contract (one job, inputs, what not to load, process, outputs, human check), and `output/`, where that run's artifacts go. The current stage is the first one whose `output/` holds no file except dotfiles, so a lone `.gitkeep` still counts as empty.

Werkmeister adds three things on top: the gate that `werkmeister pr open` runs, the PR files you approve, and the pane that shows each workspace's current stage.

The stages below come from [`icm_templates.ts`](../packages/werkmeister-core/src/strategies/icm_templates.ts).

## Reading the diagrams

A plain box is a stage and what it writes. A highlighted box marked *you're asked* is a human check: you read the named file and change its `status: proposed` to `status: decided`, or reply in chat. The last one is the PR gate, where you change a PR file's `status: draft` to `status: approved`. The diagrams use the same style as the [Quick Start](quick-start.md) flow.

In an `autonomous` workspace the agent runs each check itself, and you review on the PR ([PR files](workspace-lifecycle.md#pr-files)).

## Picking a work type

`--work-type` takes `feature` (the default), `bugfix`, `incident`, `refactor`, `spike` or `w9r-extension` on `werkmeister workspace new` (and `workspace init`). `incident` gets the bugfix stages. A type found in a repo's, your own or the organization repo's `.werkmeister/workflows/` folder uses that workflow (see [Adding your own workflow](#adding-your-own-workflow)). Any other `work_type` gets the feature stages, with a warning.

```sh
werkmeister workspace new my-fix --work-type bugfix
```

## feature

<FlowDiagram label="The feature stages" :steps="[
  { label: '01_research', note: 'inventory.md, decisions.md' },
  { label: 'decisions.md', gate: true },
  { label: '02_spec', note: 'spec.md' },
  { label: 'spec.md', gate: true },
  { label: '03_implement', note: 'diff, exercise.md, review.md' },
  { label: 'review.md', gate: true },
  { label: '04_propose', note: 'commits, PR files' },
  { label: 'PR gate', gate: true },
]" />

| Stage | Writes | You |
|---|---|---|
| `01_research`: inventory the code, surface decisions | `inventory.md`, `decisions.md` | answer every open question in `decisions.md` |
| `02_spec`: write the spec for the change | `spec.md`, any checkable artifact in the repo | the spec covers every acceptance criterion |
| `03_implement`: build it and prove it | code diff, `exercise.md`, `review.md` | read the diff and `review.md`; tests green |
| `04_propose` | see [The propose stage and the gate](#the-propose-stage-and-the-gate) | |

## bugfix and incident

<FlowDiagram label="The bugfix and incident stages" :steps="[
  { label: '01_reproduce', note: 'repro.md, a failing test' },
  { label: 'repro.md', gate: true },
  { label: '02_fix', note: 'diff, fix.md' },
  { label: 'fix.md', gate: true },
  { label: '03_exercise', note: 'exercise.md, review.md' },
  { label: 'review.md', gate: true },
  { label: '04_propose', note: 'commits, PR files' },
  { label: 'PR gate', gate: true },
]" />

| Stage | Writes | You |
|---|---|---|
| `01_reproduce`: reproduce and locate the root cause | `repro.md`, one failing test (uncommitted) | agree the root cause |
| `02_fix`: fix it at the root cause | code diff, `fix.md` | read the diff; the failing test now passes |
| `03_exercise`: prove it against the running service or the built CLI | `exercise.md`, `review.md` | the original reproduction no longer fails |
| `04_propose` | see [The propose stage and the gate](#the-propose-stage-and-the-gate) | |

## refactor

<FlowDiagram label="The refactor stages" :steps="[
  { label: '01_scope', note: 'scope.md' },
  { label: 'scope.md', gate: true },
  { label: '02_implement', note: 'diff, exercise.md, review.md' },
  { label: 'review.md', gate: true },
  { label: '03_propose', note: 'commits, PR files' },
  { label: 'PR gate', gate: true },
]" />

| Stage | Writes | You |
|---|---|---|
| `01_scope`: fix the boundary and the invariants | `scope.md` | agree what must not change |
| `02_implement`: refactor in green steps | code diff, `exercise.md`, `review.md` | read the diff and `review.md`; tests green at every step |
| `03_propose` | see [The propose stage and the gate](#the-propose-stage-and-the-gate) | |

## spike

<FlowDiagram label="The spike stages" :steps="[
  { label: '01_questions', note: 'questions.md' },
  { label: 'questions.md', gate: true },
  { label: '02_findings', note: 'findings.md' },
  { label: 'findings.md', gate: true },
  { label: 'PR gate', note: 'only with a PR file', gate: true },
]" />

| Stage | Writes | You |
|---|---|---|
| `01_questions`: frame what the spike must answer | `questions.md` | agree the questions and what settles them |
| `02_findings`: answer them with evidence | `findings.md` | decide the next piece of work |

A spike has no propose stage. The recommendation in `findings.md` becomes the brief of the next workspace, or the spike ends there. Only when the brief asks for a repo deliverable does findings also write a `pr-<worktree>.md`, and then the gate applies to it ([Spikes](workspace-lifecycle.md#spikes)).

## w9r-extension

<FlowDiagram label="The w9r-extension stages" :steps="[
  { label: '01_design', note: 'design.md' },
  { label: 'design.md', gate: true },
  { label: '02_build', note: 'the extension, exercise.md' },
  { label: '03_propose', note: 'commits, PR files' },
  { label: 'PR gate', gate: true },
]" />

| Stage | Writes | You |
|---|---|---|
| `01_design`: pin the extension's kind, home, name and proof | `design.md` | approve `design.md` |
| `02_build`: write the extension and prove it loads and works | the extension files, `exercise.md` | read the diff and `exercise.md` |
| `03_propose` | see [The propose stage and the gate](#the-propose-stage-and-the-gate) | |

Use it for a declarative werkmeister extension: a skill, an ICM workflow or a services.yaml fragment (including a [new archetype](registry-fragments.md#archetypes)). Design names the kind, where it lives (the werkmeister repo or an app repo's `.werkmeister/`) and the proof, a `with-fixture-workspace` run for a workflow or a fragment; build writes the extension and runs that proof. Code extensions (pane mods, hooks, MCP tools, CLI commands, harness adapters, issue-tracker backends, changes to the built-in archetypes) use `feature`.

## Giving agents app-specific stage steps

The ICM stages are the same for every app. For the steps your app needs that they can't know, add `stages:` to the service in its repo's `.werkmeister/services.yaml`. Every ICM workspace that covers the service then shows that text in the matching stage contract. For a GraphQL subgraph behind a router:

```yaml
services:
  products:
    path: services/products
    type: api
    validate: "Query the changed field through the local router and check the response."
    stages:
      research: "List the entities and @key fields this subgraph owns or extends; note which other subgraphs resolve them."
      spec: "State the schema diff and whether it is additive."
      implement: "Run supergraph composition (rover supergraph compose) and fix composition errors before the tests."
      exercise: "Query the changed field through the local router, not the subgraph directly."
```

An archetype, built in or [declared in a fragment](registry-fragments.md#archetypes), can carry the same `stages:` as a default for its services, and a service's own text wins, per role. Roles, the 600-character limit and how the text is shown: [Registry fragments § Stage text](registry-fragments.md#stage-text). The next `werkmeister workspace init` after `werkmeister registry sync` picks up a change.

## Adding your own workflow

A team can add its own work type, with its own stages, without changing werkmeister. A workflow is a folder named after the type:

```text
review/
  workflow.yaml        the stage list
  stages/
    triage.md          one contract per stage
    report.md
```

### Where werkmeister looks

For `--work-type review`, init uses the first `review/workflow.yaml` it finds in:

1. each repo in the workspace, at `<repo>/.werkmeister/workflows/review/` (repos in name order)
2. your own folder, `~/.werkmeister/workflows/review/`
3. the organization repo, at `<standards_dir>/.werkmeister/workflows/review/`, for a type several repos share. `<standards_dir>` is the standards checkout `overrides.standards_dir` names in `~/.werkmeister/config.yaml` (default `~/.werkmeister/standards`)
4. the built-in of that name, if there is one, else the feature stages

The first one found replaces the rest whole: a folder named `spike` replaces the built-in spike, and stages are never mixed. Init prints where the workflow came from:

```text
[info] work_type "review": workflow from ~/repos/api/.werkmeister/workflows/review.
[info] work_type "spike": workflow from ~/.werkmeister/workflows/spike (replaces the built-in spike).
[info] work_type "audit": workflow from ~/.werkmeister/workflows/audit; shadows ~/repos/standards/.werkmeister/workflows/audit.
```

The third line shows your own folder's type winning over the organization repo's. When two repos in one workspace both define the type, init warns that the second is shadowed. The create form lists the types it finds in `~/.werkmeister/workflows/`, in the organization repo and in each registered repo's checkout. For a type that exists only on a branch, type it under the wizard's "Other" choice or pass `--work-type`.

### `workflow.yaml`

```yaml
version: 1
stages:
  - name: triage                # lowercase-hyphen; also the file stages/triage.md
    job: sort the findings      # the stage's one-line job
    writes: findings.md         # what its output/ holds
    check: read findings.md     # the human check, in a few words
    grants: [issue view]        # optional, from the allowlist below
  - name: report
    job: write the report
    writes: report.md
    check: approve the report
```

Optional per stage: `enter`, `gate`, `standards`, `grants` and `role`. Init renders the stages as `stages/01_triage/`, `stages/02_report/` and so on, in this order.

`role` (`research`, `spec`, `implement` or `exercise`, or a list of them) makes the stage take the workspace services' `stages:` text for that role, as the built-in stages do ([Stage text](registry-fragments.md#stage-text)). A stage without it takes none. `werkmeister workflow export` writes each built-in stage's roles.

`grants` pre-approves commands for the whole run, so a workflow in a repo, the organization repo included, may only ask for `issue start`, `issue view` and `pr push:*`. One in your own `~/.werkmeister/workflows/` may also ask for the built-ins' other four, `pr autosquash:*`, `pr thread:*`, `pr hold:*` and `workspace serve:*`. A repo can't, because `workspace serve` follows symlinks out of the workspace, `pr autosquash` rewrites the shared repo's refs, and `pr thread` and `pr hold` comment on GitHub. A workflow in a cloned repo can't pre-approve anything else, such as `feature up` or `pr open`. Which set a workflow gets follows its real path, so a symlink from `~/.werkmeister/workflows/` into a repo gets the repo's set.

### Stage files

Each `stages/<name>.md` uses the sections of a rendered stage `CONTEXT.md`. The text before the first `##` is the stage's one job. Then come `## Inputs`, `## Do NOT load`, `## Process`, `## Outputs` and `## Human check`, plus an optional `## Self-check`. A `##` line inside a code fence is text, not a section. In `## Inputs`, `## Process` and `## Outputs` an unindented `- ` or `N.` line outside a code fence starts an item. Every line under it (a table, an indented paragraph or sub-list, a code fence, a blank line inside) stays in that item as written. Leave out `## Pre-approved` and the issue-start step: werkmeister adds them.

Three variables are filled in:

| Variable | Becomes |
|---|---|
| <code v-pre>{{repos}}</code> | the workspace's code worktrees |
| <code v-pre>{{restart}}</code> | how to reload the running code |
| <code v-pre>{{at:&lt;stage&gt;}}</code> | the path from this stage to another, e.g. `../01_triage` |

### Errors

Init checks the whole workflow after it makes the worktrees (a repo's workflow lives in one) and before it writes `.env`, `.werkmeister/bin/` or any stage file. A mistake fails init with the folder and the reason, and never falls back to a built-in:

```text
[err]  ICM workflow ~/.werkmeister/workflows/review: stages[0]: grants pr open not allowed (allowed: issue start, issue view, pr push:*)
```

It also fails on a `version` other than 1, an empty `stages:`, a stage without `name`, `job`, `writes` or `check`, or a missing `stages/<name>.md`. In a stage file it fails on an unknown or empty section, a line in Inputs, Process or Outputs above the section's first item (named by its line number), and an unknown <code v-pre>{{variable}}</code>.

### Create a workflow

1. Run the icm-architect skill on the recurring job. It finds the stages where a person stops to check, and writes one `CONTEXT.md` per stage.
2. Walk-test it once by hand in a scratch folder.

### Turn it into a template

1. Make `<repo>/.werkmeister/workflows/<type>/` for one repo's team, `<standards_dir>/.werkmeister/workflows/<type>/` for every repo, or `~/.werkmeister/workflows/<type>/` for yourself.
2. Copy each stage's `CONTEXT.md` to `stages/<name>.md`, without the `NN_` prefix: the order comes from `workflow.yaml`.
3. Replace paths to other stages with <code v-pre>{{at:&lt;stage&gt;}}</code> and repo paths with <code v-pre>{{repos}}</code>. Delete `## Pre-approved` and the issue-start step.
4. Write `workflow.yaml` as above.
5. Run `werkmeister workspace new <ws> --work-type <type>` and check the `workflow from` line.
6. For the repo or organization level, commit the folder, so everyone who checks the repo out gets it.

Or let werkmeister do steps 2–4: `werkmeister workflow export <workspace> --to <dir>` writes `workflow.yaml` and `stages/<name>.md` from an icm workspace, strips what werkmeister adds and puts the variables back. It refuses a `--to` that exists and is not empty, and checks that the folder loads before it finishes. An export of a feature, bugfix or refactor workspace carries `workspace serve:*`, `pr autosquash:*`, `pr thread:*` and `pr hold:*`, so it loads only from `~/.werkmeister/workflows/<type>/`: for a repo, delete those grants from `workflow.yaml`, and the command warns which. An autonomous workspace never rendered its human checks, so its export uses each self-check as the human check: edit those. Any other workspace never rendered its self-checks, so the export takes each one from the workspace's template where the stage's human check is unchanged, and warns where it was edited. To start from a built-in, export any workspace of that type.

### Update a workflow

1. Edit the folder. For the repo level, do it on a branch and merge it like code: a workspace reads the workflow from its own worktree, so it sees the version its branch has. The organization level is read from the standards checkout itself, so a merged change reaches a machine when that checkout is pulled.
2. New workspaces get the new version.
3. Existing workspaces keep the version they were built from until you sync them. Init records the folder, its `version` and a hash of `workflow.yaml` and the stage files in `.werkmeister/workflow.lock`. After an edit to the folder, `werkmeister skills check` names it by its absolute path, then lists the contracts that differ:

   ```text
   ✗ template changed since init: /home/me/.werkmeister/workflows/review
   ✗ stages/01_triage/CONTEXT.md
   Workflow template /home/me/.werkmeister/workflows/review changed since init — run `werkmeister skills sync` to re-render its stage contracts.
   ```

   `werkmeister skills sync` re-renders them and updates the lock. A sync with nothing to re-render leaves the lock as it is. A workspace built from a built-in has no lock. If the stage list changed during a run, init and sync leave the stages alone. Move `stages/` aside to regenerate them. A removed workflow folder is still reported, as `template changed since init: <folder>`, even when the stage list changed: restore the folder, or move `stages/` aside and rerun init.

A workflow that stops loading after init (an edit with a mistake) pre-approves nothing until it is fixed, and `skills check` and `sync` fail with its error.

### Try a workflow in a fixture

In any workspace, `.werkmeister/bin/with-fixture-workspace` builds a throwaway workspace from a workflow folder under one of your worktrees, with a temporary HOME. It runs the werkmeister worktree's own build, or the installed CLI when the workspace has no werkmeister worktree. A file flag takes a path relative to a worktree or an absolute path inside one; a relative path that exists in several worktrees is refused, unless the running build's own worktree has it. `--workspace`, `--config` and `--running` also take a file under the workspace's own `stages/`, such as `stages/03_exercise/output/budget.yaml`, so evidence files stay where they are. `--workspace-field <key>=<value>` (repeatable) sets one workspace.yml field without a file. `--exec-runs` needs a werkmeister worktree. `--workflow <dir>` seeds the folder at that HOME's `.werkmeister/workflows/<folder name>/` (`--workflow-in repo` puts it in the fixture's code repo instead), and `--then-append <path> <text>` edits a seeded file between steps (`--then-write <path> <text>` creates a stage output such as `stages/<stage>/output/decisions.md` instead, never a PR file):

```sh
with-fixture-workspace --workflow .werkmeister/fixture/workflows/review workspace init --no-build --then skills check
with-fixture-workspace --workflow .werkmeister/fixture/workflows/review workspace init --no-build \
  --then-append workflow:stages/triage.md "edited" --then skills check   # exits 1: template changed since init
```

### Example: a sprint workflow

[`docs/examples/workflows/sprint/`](examples/workflows/sprint/workflow.yaml) runs one Scrum sprint per workspace, for product and delivery work rather than code. It has five stages. The first three are `refine` (refined backlog and definition of done), `plan` (sprint goal and sprint backlog) and `standup` (one dated progress entry per check-in). Then come `review` (verdicts against the definition of done, demo notes, velocity, carry-over) and `retro` (owned actions and the next sprint's brief). The sprint length and capacity come from each run's `BRIEF.md`. Tracker keys are plain references: the tracker keeps each item's status, and every tracker change is a step for the person.

It shows three optional fields at work. `gate: sprint-plan.md` makes the team's commitment a `status: decided` flip. `standup` repeats, so `review` uses `enter:` to start only once `progress.md` ends with `## Sprint closed`. `grants: [issue view]` lets refine and plan read tracker keys. To use it, copy the folder to `<repo>/.werkmeister/workflows/sprint/` or `~/.werkmeister/workflows/sprint/`, then create a workspace with `--work-type sprint`. [Product-lifecycle workflows](research/product-lifecycle-workflows.md) ranks other candidates.

## The propose stage and the gate

feature, bugfix/incident, refactor and w9r-extension end at the same propose stage. It walks every acceptance criterion (PASS, FAIL, or MANUAL for one only a reviewer can check), commits in each code worktree, and writes `output/pr-<worktree>.md` per repo at `status: draft`.

You read each PR file and set `status: approved`: that is the approval. `werkmeister pr open` then runs the gate and, when it passes, pushes the branch and opens the PR. Merging is yours.

The gate's checks (stages, acceptance, clean, the service tests, exercise, review, release and more) are each defined in [The gate](workspace-lifecycle.md#the-gate); the PR file format is in [PR files](workspace-lifecycle.md#pr-files) and the commands are in [Commands](workspace-lifecycle.md#commands).
