# Werkmeister — Code Style Guide

> **Canonical, cross-repo standard — a thin index.** The rubric and per-repo notes that used
> to live in this file are decomposed into one module per concern under
> [jbbz-sandbox/sandbox-standards](https://github.com/jbbz-sandbox/sandbox-standards), each carrying frontmatter <!-- name-check: ignore -->
> (`domain:`, `summary:`, `applies_to:`, `phase:`) consumed by the JIT context system —
> see [jit-context-system.md](jit-context-system.md). Change the modules by PR to that repo
> ([Where standards live](#where-standards-live)); this index just routes.
>
> Living documents. When a code review keeps surfacing the same nit, encode it in the matching
> module so it only has to be said once. Start small; extend as patterns emerge — the
> graduation pipeline (`decision` note → `werkmeister notes graduate` → `w9r-author`) is the
> sanctioned path.

For docs prose, see [Writing docs](docs-style.md). This page covers code.

## Modules

Each domain is `<domain>/STANDARD.md` (+ optional `references/*.md`) in
[sandbox-standards](https://github.com/jbbz-sandbox/sandbox-standards), which the CLI resolves via `overrides.standards_dir`. <!-- name-check: ignore -->
The domain table — what each one covers — lives in
[jit-context-system.md §3](jit-context-system.md#3-content-model--the-standards-tree); it is
not duplicated here.

`comments` and `engineering` are the universal base: active in every repo that hasn't
[opted out](registry-fragments.md#choosing-standards), ungated by file type. The
rest (`service`, `config`, `auth`, `testing`, `observability`, `data`, `ui`) load only when a
changed file matches their `applies_to` globs.

## Per-repo notes

The rubric is identical everywhere; what differs per repo is *which* quirks most often justify
a comment. One snippet per repo under
[repos/](https://github.com/jbbz-sandbox/sandbox-standards/tree/HEAD/repos) in that repo. These are referenced from <!-- name-check: ignore -->
standard bodies — they are not loadable standards in their own right.

## How standards reach a workspace

Which modules apply to a given ephemeral workspace is computed from the archetype of each
service and each repo's `standards` / `standards_remove` in `~/.werkmeister/services.yaml` (plus
`.werkmeister/workspace.yml` `standards_override`) and rendered as a **"Standards routing"** block in
the workspace's generated `AGENTS.md`. The universal base is active unless one of those drops it.

Full mechanism — resolution, generated skills, entry skills, agents, hooks, the standards
gate: [jit-context-system.md](jit-context-system.md).

## Where standards live

Decided in SW-1352.

- **One checkout per machine.** The standards repo has one checkout per machine, found through `overrides.standards_dir` (default `~/.werkmeister/standards`). A workspace gets no standards worktree of its own. Standards for one repo's own code go in `<repo>/.werkmeister/standards/` instead. They load from the workspace's own worktree, so they are pinned and reviewed with that repo's code.
- **Pinned per wave.** The checkout stays on `main` and should move only at the start of a wave, when the CLI is rebuilt (SW-1220). ICM stages read it live, so its HEAD is the wave's standards. No wave step pulls it yet (SW-1514, below), so until then it moves only when someone pulls it. JIT workspaces copy the modules into their `w9r-<domain>-standard` skills at init.
- **Changed by PR.** Every change to the standards repo, post-mortem edits and new modules included, goes through a PR there. Nobody commits to the checkout's `main`, and `werkmeister standards check` warns when its changes are not on origin. `werkmeister standards edit` opens a worktree of the repo inside the workspace, on the branch `<user>/<workspace>-standards`; `werkmeister standards pr --title "<title>"` opens the PR and removes the worktree. `werkmeister notes graduate` does both itself; its PR stays a draft until the `TODO(graduate)` placeholders are filled in. Close-out refuses while an edit is not published.
- **Kept in their own repo.** The alternatives, and why not:
  - Moving them into werkmeister as a default set: only some modules are generic (others are about one org's auth, data or service stack), and today an override replaces the default rather than adding to it.
  - Shipping them as a package: the tree would be read-only, and `notes graduate` writes to it.
  - Folding them into archetypes: archetypes choose standards, and the universal modules (`comments`, `engineering`) belong to no archetype.

Not built yet:

- [SW-1514](https://jory-group.atlassian.net/browse/SW-1514): wave start pulls the checkout and records its commit. Until then, run `git pull --ff-only` in the checkout at wave start, by hand.

## Candidate standards

Judged in SW-1352. Generic modules go in the standards repo. App-specific guidance goes in an archetype, a repo's `.werkmeister/services.yaml` or its own `.werkmeister/standards/` (SW-143).

| Candidate | `applies_to` | Kind | Outcome |
|---|---|---|---|
| Security | `**/*.ts`, `**/*.js`, `**/*.py`, `**/*.go` | generic | [SW-1517](https://jory-group.atlassian.net/browse/SW-1517) |
| TypeScript/Node | `**/*.ts`, `**/*.mts`, `**/*.cts`, `**/*.mjs` | generic | [SW-1518](https://jory-group.atlassian.net/browse/SW-1518) |
| Database migrations | `**/migrations/**`, `**/*.sql`, `**/alembic/**`, `**/prisma/**` | generic | [SW-1519](https://jory-group.atlassian.net/browse/SW-1519) |
| CLI design | `**/bin/**`, `**/cli/**`, `**/commands/**` | generic | [SW-1520](https://jory-group.atlassian.net/browse/SW-1520) |
| React/web UI | `**/*.tsx`, `**/*.jsx` | generic | [SW-1521](https://jory-group.atlassian.net/browse/SW-1521), added to `ui`, not a new module |
| REST/GraphQL APIs | `**/routes/**`, `**/*.graphql`, `**/resolvers/**` | generic | rejected: `service` already covers it |
| Mobile clients | `**/*.swift`, `**/*.kt`, `**/ios/**`, `**/android/**` | archetype | rejected for now: no mobile service yet |
| Infrastructure as code | `**/*.tf`, `**/Chart.yaml`, `**/charts/**`, `**/cdk/**` | generic | rejected for now: no repo holds any yet |
| CI workflows | `.github/workflows/**` | lint | rejected as prose: `lint:workflows` checks them |
| Dependency and licence policy | `**/package.json`, lockfiles | check | rejected: `pnpm run licenses` checks licences, and `engineering` covers new dependencies |
| Performance budgets | none (not tied to a file type) | per repo | rejected: `engineering` covers the rule, and the numbers go in each repo's `validate:` |
| Docs and changelogs | `**/*.md`, `.changeset/*.md` | per repo | rejected: a repo's own standards or docs checks |

## Standard, skill, contract or check?

Before you write a rule down, find its home. Take the first row that fits.

| The rule is… | It goes in | It loads |
|---|---|---|
| Something a tool can decide mechanically | A lint rule or a check script the gate runs. Prefer this to prose in any row below | On every gate run |
| A property the code must have, judged by reading a diff (naming, error handling, test shape, logging fields), that a reviewer can cite | A standard: `<domain>/STANDARD.md` in the standards repo, or `<repo>/.werkmeister/standards/` when only that repo's code has it | By file type (`applies_to`) |
| A procedure an agent runs: steps, commands, tools, with a stopping point | A skill | By intent, not by file |
| What a pipeline stage must produce or check, in every workspace | Stage-contract text | By stage |
| How to build, run or exercise one service or app type | That repo's `.werkmeister/services.yaml` `test:` or `validate:`, or its archetype | By service |

A rule that is both a property and a procedure splits in two: the property goes in the standard, and the steps go in a skill that links to it. App-specific guidance never goes in a generic standard, skill or stage template (SW-143). It goes in the last row, or in that repo's own standards.
