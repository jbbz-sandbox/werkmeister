# Workspace repos under `code/` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** New workspaces put every repo worktree in `code/<repo>`, ignored by one `/code/` rule, and get a `<workspace>.code-workspace` file that shows every repo's changes in VS Code. Existing workspaces keep working where they are.

**Architecture:** One module, `workspace_layout.ts`, owns where a workspace's repos live. Everything else asks it: `repoDir` for an absolute path, `repoRel` for a root-relative one, and `repoDirs` to scan. Whether a workspace has a `code/` folder picks the layout for the whole workspace, so a workspace never has repos in both places.

**Tech Stack:** TypeScript (`tsc`), Node `node:test` against `dist/`, pnpm/turbo.

**Spec:** `docs/superpowers/specs/2026-12-19-workspace-code-dir-design.md`

## Global Constraints

- Folder name: `code`, exported once as `REPOS_DIR`. No other file writes the literal `"code"` as a path segment.
- Layout is chosen per workspace: `<ws>/code` is a directory → new layout; otherwise old layout (`<ws>/<repo>`). This refines the spec's per-repo fallback, so a workspace can never be half and half.
- Old-layout workspaces must behave exactly as today, including the per-repo ignore lines.
- The PR file's `worktree:` value stays the bare repo name. Paths are built from it with `repoDir`.
- The `.code-workspace` file is tracked on the record branch, not ignored.
- Build before testing: tests import `../dist/*.js`.
- Test command: `cd packages/werkmeister-core && pnpm build && sh ./run-tests.sh test/<file>.test.mjs`
- Full gate before the last commit: `pnpm build && pnpm typecheck && pnpm test && pnpm lint`

## Review Focus

1. **Root `git status` in a new workspace must not list `code/`.** If the ignore rule is wrong, the record branch commits whole repo worktrees. (Task 2)
2. **Adding a repo to an old workspace puts it at the root, not in `code/`.** (Task 1, Task 2)
3. **A session started inside `code/<repo>` resolves to the workspace root**, not to `code/`, and not to the folder that holds all workspaces. (Task 3)
4. **PR files are read in a new workspace, and the SW-1300 check still refuses** `../x`, `a/b` and a symlink that leaves the workspace. (Task 5)
5. **`git -C code/<repo> …` is allowed without a prompt** in autonomous runs, as `git -C <repo>` is today. (Task 6)

---

### Task 1: Layout module and the scans

**Files:**
- Create: `packages/werkmeister-core/src/workspace_layout.ts`
- Modify: `packages/werkmeister-core/src/standards.ts` (`repoDirs` at :162 moves to the new module; re-export it from `standards.ts` so its ~20 importers don't change)
- Modify: `packages/werkmeister-core/src/worktrees.ts` (`listRepoWorktrees` :296 is built on `repoDirs`)
- Modify: `packages/werkmeister-core/src/test_run.ts` (`playwrightSearchDirs` :39) and `src/dashboard_seed.ts` (:629-631) to call `repoDirs` in place of their own scans
- Modify: `packages/werkmeister-core/src/index.ts`: export the new module
- Test: `packages/werkmeister-core/test/workspace-layout.test.mjs`

**Interfaces:**
- Produces:
  - `REPOS_DIR: "code"`
  - `usesCodeDir(ws: string): boolean`: `<ws>/code` is a directory (symlinks followed)
  - `repoDir(ws: string, repo: string): string`: absolute path; `<ws>/code/<repo>` when `usesCodeDir`, else `<ws>/<repo>`. It doesn't check that the repo exists.
  - `repoRel(ws: string, repo: string): string`: `"code/<repo>"` or `"<repo>"`, POSIX separators
  - `repoDirs(ws: string): string[]`: sorted absolute paths of child dirs holding `.git`, scanning `<ws>/code` in the new layout or `<ws>` in the old one. It keeps today's rules: dot dirs skipped, symlinked dirs count, never throws.
  - `listRepoWorktrees(ws)` keeps its signature `Promise<Array<{ repo: string; dir: string }>>`, with `repo = basename(dir)`.

- [ ] **Step 1: Write the failing tests** in `test/workspace-layout.test.mjs`. Each one builds a temp dir with `fs.mkdtempSync` and fakes repos as `mkdir <dir>/.git`:
  - `old layout: repoDir and repoRel use the root`: no `code/`, so `repoDir(ws,"api") === join(ws,"api")` and `repoRel(ws,"api") === "api"`.
  - `new layout: repoDir and repoRel use code/`: `code/` exists, so `repoDir(ws,"api") === join(ws,"code","api")` and `repoRel(ws,"api") === "code/api"`.
  - `new layout: repoDirs scans code/ only`: `code/api/.git` and `code/web/.git`, plus a stray `<ws>/old/.git`, give `[join(ws,"code","api"), join(ws,"code","web")]`.
  - `old layout: repoDirs skips dot dirs and code-less roots` (keeps today's behavior): `.claude/.git` is ignored.
  - `repoDirs of a missing workspace is []`.
  - `listRepoWorktrees matches repoDirs in the new layout`: the same entries, `repo` set to the basename.
- [ ] **Step 2: Run it and confirm it fails.** Run `cd packages/werkmeister-core && pnpm build && sh ./run-tests.sh test/workspace-layout.test.mjs`. Expected: FAIL, `Cannot find module '../dist/workspace_layout.js'`.
- [ ] **Step 3: Implement the module.** Move `repoDirs` and `isDirFollowingLinks` in from `standards.ts`, adding the `usesCodeDir` branch. Re-export `repoDirs` from `standards.ts`. Rewrite `listRepoWorktrees` as `repoDirs(ws).map(dir => ({ repo: basename(dir), dir }))`, keeping it `async`. Point the scans in `test_run.ts` and `dashboard_seed.ts` at `repoDirs`.
- [ ] **Step 4: Run the new test plus `test/standards-check.test.mjs`, `test/repo-standards.test.mjs` and `test/worktrees-sync.test.mjs`.** Expected: PASS.
- [ ] **Step 5: Commit**: `feat(core): workspace_layout owns where a workspace's repos live`

### Task 2: New workspaces create `code/` and ignore it

**Files:**
- Modify: `packages/werkmeister-core/src/workspace_init.ts`. Where the root worktree is created (:443), `mkdir <ws>/code` for a brand-new workspace only. Reconcile (:620, :638, :655) uses `repoDir`. The info line (:914) prints `repoRel`.
- Modify: `packages/werkmeister-core/src/worktrees.ts`. `writeWorkspaceGitignore(ws, repos)` writes the single line `/code/` when `usesCodeDir(ws)`, else today's `/<repo>/` lines.
- Modify: `packages/werkmeister-core/src/fixture_workspace.ts`. New option `codeDir?: boolean` on `FixtureOptions` (:35) creates `<ws>/code` and places repos with `repoDir` (:449).
- Test: `packages/werkmeister-core/test/worktrees-gitignore.test.mjs` (add cases), `test/workspace-code-dir-init.test.mjs` (new)

**Interfaces:**
- Consumes: `usesCodeDir`, `repoDir`, `repoRel`, `REPOS_DIR` (Task 1)
- Produces: `FixtureOptions.codeDir?: boolean`, used by Tasks 3-8 tests

- [ ] **Step 1: Write the failing tests.**
  - In `worktrees-gitignore.test.mjs`, `new layout ignores code/ with one rule`: `git init` the ws, `mkdir code/api` with a file in it, call `writeWorkspaceGitignore(ws, ["api","web"])`. Assert the managed section contains `/code/` and no `/api/` line, and that `git status --porcelain` lists no path starting with `code/` (Review Focus 1).
  - In the same file, `old layout keeps one rule per repo`: no `code/`, so the section has `/api/` and `/web/`.
  - In `workspace-code-dir-init.test.mjs`, `init on a new fixture workspace puts repos under code/`: use the fixture with `codeDir: true` and run init the way `test/strategy-icm-init.test.mjs` does. Assert `existsSync(join(ws,"code",name,".git"))` and that `<ws>/<name>` does not exist.
  - Same file, `adding a repo to an old workspace lands at the root`: an old-layout fixture, a second repo added to `workspace.yml`, then reconcile. Assert `existsSync(join(ws,name2,".git"))` and that there is no `code/` dir (Review Focus 2).
- [ ] **Step 2: Run them and confirm they fail.** Expected: FAIL on the `/code/` assertion and on the `code/<name>` path.
- [ ] **Step 3: Implement it** as listed under Files.
- [ ] **Step 4: Run these two files and `test/strategy-icm-init.test.mjs`.** Expected: PASS.
- [ ] **Step 5: Commit**: `feat(core): new workspaces keep repo worktrees under code/`

### Task 3: Finding the workspace from a directory

**Files:**
- Modify: `packages/werkmeister-core/src/config.ts` (`detectWorkspaceFromCwd` :361-385)
- Modify: `packages/werkmeister-core/src/workspace_init.ts` (`findWorkspaceRoot` fallback :508-511)
- Modify: `packages/werkmeister-core/src/workspace_prompts.ts` (`scrapeIssueId` :259-262 iterates `repoDirs(ws)`)
- Test: `packages/werkmeister-core/test/workspace-detect-code-dir.test.mjs`

**Interfaces:**
- Consumes: `repoDirs` (Task 1), `FixtureOptions.codeDir` (Task 2)
- Produces: no new names. Both finders return the nearest ancestor holding `.werkmeister/workspace.yml`, the same rule `gate.ts:126` uses. Reuse that function if it's exported, or export it.

- [ ] **Step 1: Write the failing tests.** On a `codeDir: true` fixture, `detectWorkspaceFromCwd` called from `<ws>/code/<repo>/src`, from `<ws>/code` and from `<ws>` returns `<ws>` each time (Review Focus 3). Repeat on an old-layout fixture from `<ws>/<repo>/src` (unchanged). `scrapeIssueId` finds the ID from the branch of a repo under `code/`.
- [ ] **Step 2: Run them and confirm they fail.** Expected: FAIL, since the cwd inside `code/<repo>` currently resolves to `<ws>/code`.
- [ ] **Step 3: Implement it.** Replace the "child has `.git`" and "parent of nearest `.git`" steps with the walk up to `.werkmeister/workspace.yml`. Keep any later fallback the function already has.
- [ ] **Step 4: Run the test and the existing config/detect tests** (`grep -l detectWorkspaceFromCwd test/*.mjs`). Expected: PASS.
- [ ] **Step 5: Commit**: `fix(core): find the workspace by workspace.yml, not by the nearest .git`

### Task 4: Paths built from a repo name

**Files (each `join(ws, repo)` becomes `repoDir(ws, repo)`):**
- `src/build_caches.ts:119`, `src/repo_origin.ts:22`, `src/coverage.ts:212`
- `src/generate.ts:587, 627, 813, 837, 908, 980, 1003, 1010, 1013`. The container-side mount targets stay as they are; only host paths change.
- `src/archetypes.ts:512`. Also `wrappedTestCommand` (:213-222): stop resolving `"../../.."` from `tempHome`. Add a `workspaceRoot: string` parameter and use `repoDir(workspaceRoot, repo)`. Update its callers and `hooks_gen.ts:622`.
- `src/harness/claude/claude_md.ts:105`
- `src/pr_lifecycle.ts`: every `path.join(ws, file.dir)` / `path.join(ws, f.dir)` (979, 1035, 1633, 1809, 1822, 2926, 3046, 3344, 3357, 3392, 3738, 3821, 4554, 5093, 6170) and the join inside `ownWorktree` (:5350)
- Test: `packages/werkmeister-core/test/workspace-code-dir-paths.test.mjs`

**Interfaces:**
- Consumes: `repoDir` (Task 1), `FixtureOptions.codeDir` (Task 2)
- Produces: `wrappedTestCommand(..., workspaceRoot: string)`, with the new parameter appended

- [ ] **Step 1: Write the failing tests** on a `codeDir: true` fixture:
  - `generate marks a code/ repo's service as local`: the service whose repo is under `code/` is in the local set, not on-demand (generate.ts:587/627).
  - `compose host mounts point into code/`: the generated compose file's `${REPO}` and `src` mounts start with `<ws>/code/<repo>`.
  - `wrappedTestCommand resolves the repo under code/`: the command contains `<ws>/code/<repo>`.
  - `ownWorktree finds a PR file's worktree under code/`.
- [ ] **Step 2: Run them and confirm they fail.** Expected: FAIL, since paths point at `<ws>/<repo>`.
- [ ] **Step 3: Replace each listed join.** Afterwards, `grep -nE "join\((ws|workspaceRoot|workspace), *(repo|name|file\.dir|f\.dir|def\.repo|cfg\.repo|entry\.repo|svc\.repo)" src` returns nothing outside `workspace_layout.ts`.
- [ ] **Step 4: Run the new test, the generate, archetype and pr-lifecycle tests** (`grep -l "generate\|wrappedTestCommand\|ownWorktree" test/*.mjs`), and `pnpm typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**: `refactor(core): build every repo path through repoDir`

### Task 5: PR files and the SW-1300 own-worktree check

**Files:**
- Modify: `packages/werkmeister-core/src/pr_state.ts`. `notOwnWorktree` (:227-233) checks `dirname(realpath(dir)) === realpath(dirname(repoDir(ws, name)))`, where `dir = repoDir(ws, name)`, and keeps the bare-basename rule for `name`. Warning text at :148 becomes "a code worktree folder in the workspace".
- Modify: `packages/werkmeister-core/test/gate-helpers.mjs` (:44-45). Add a `codeDir` flag that builds `ws/code/<worktree>/.git`.
- Test: `packages/werkmeister-core/test/pr-file-worktree-bounds.test.mjs` (add cases)

**Interfaces:**
- Consumes: `repoDir` (Task 1)

- [ ] **Step 1: Write the failing tests** in `pr-file-worktree-bounds.test.mjs`, new layout:
  - `readPrFiles reads a PR file whose worktree is under code/`
  - `still refuses worktree "../x", "a/b", and a code/<name> symlink to a dir outside the workspace` (Review Focus 4)
  - the existing old-layout cases must stay green.
- [ ] **Step 2: Run it and confirm it fails.** Expected: FAIL, because the PR file is skipped.
- [ ] **Step 3: Change the check** as listed under Files.
- [ ] **Step 4: Run the file.** Expected: PASS, with the old cases unchanged.
- [ ] **Step 5: Commit**: `fix(core): own-worktree check follows the workspace layout (SW-1300)`

### Task 6: Allow rules for `git -C`

**Files:**
- Modify: `packages/werkmeister-core/src/hooks_gen.ts` (:698). `gitRules([d, repoRel(ws, basename(d))])`, keeping the absolute path and replacing the bare name with the root-relative path.
- Test: the existing hooks_gen allow-rule test (`grep -l gitRules test/*.mjs`, likely `test/allow-rules-reach.test.mjs`)

**Interfaces:**
- Consumes: `repoRel`, `repoDirs` (Task 1)

- [ ] **Step 1: Write the failing test.** On a `codeDir: true` fixture, the generated allow rules match `git -C code/<repo> status` and `git -C <ws>/code/<repo> status` (Review Focus 5). In the old layout they still match `git -C <repo> status`.
- [ ] **Step 2: Run it and confirm it fails.**
- [ ] **Step 3: Implement it.**
- [ ] **Step 4: Run it.** Expected: PASS.
- [ ] **Step 5: Commit**: `feat(core): allow git -C code/<repo> in generated rules`

### Task 7: Text agents read

**Files:**
- `src/strategies/icm.ts:130` renders `{{repos}}` as `../../${repoRel(ws, r)}/`. The reverse mapping at :731 accepts both `../../code/<r>/` and `../../<r>/`. :333-334 has the AGENTS.md layout row `` `${repoRel(ws,name)}/` ``.
- `src/harness/claude/claude_md.ts:110` (routing row), `:246` (layout lines) and `:677` (`--cwd` text) use `repoRel`.
- `src/strategies/icm_templates.ts:479, 485, 938, 1018` and `src/pr_rules.ts:44, 48, 49` are static text. Write `git -C <worktree path>` and define it once as: "`code/<worktree>`; in workspaces created before the `code/` folder, `<worktree>`". The `worktree:` value in a PR file stays the bare name (Global Constraints).
- Test: extend `test/strategy-icm-init.test.mjs`

**Interfaces:**
- Consumes: `repoRel` (Task 1)

- [ ] **Step 1: Write the failing tests.** On a `codeDir: true` fixture after init: a stage `CONTEXT.md` contains `../../code/<repo>/`, AGENTS.md has a row `` `code/<repo>/` ``, and CLAUDE.md's layout line starts `- code/<repo>/`. On an old-layout fixture, the same files have the unprefixed form.
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement the text changes** listed under Files.
- [ ] **Step 4: Run the test, plus `pnpm docs:check` if any changed text is mirrored in docs.** Expected: PASS.
- [ ] **Step 5: Commit**: `docs(core): generated workspace text names code/<repo>`

### Task 8: The `.code-workspace` file

**Files:**
- Modify: `packages/werkmeister-core/src/worktrees.ts`. Add `writeCodeWorkspace(ws: string, repos: string[]): void`.
- Modify: `packages/werkmeister-core/src/workspace_init.ts` (:916). Call it right after `writeWorkspaceGitignore`, with the same repo list.
- Test: `packages/werkmeister-core/test/code-workspace-file.test.mjs`

**Interfaces:**
- Consumes: `repoRel` (Task 1)
- Produces: `writeCodeWorkspace(ws, repos)` writes `<ws>/<basename(ws)>.code-workspace`, 2-space JSON plus a newline:
  ```json
  { "folders": [ { "name": "workspace", "path": "." }, { "name": "<repo>", "path": "<repoRel>" } ] }
  ```
  Repos come in the order given. It overwrites the whole file every time; the file is werkmeister's.

- [ ] **Step 1: Write the failing tests.**
  - `lists the root then each repo under code/`: parse the JSON and deep-equal the folders for `["api","web"]` in the new layout.
  - `old layout uses root-level paths`.
  - `rewrite drops a removed repo`: call it with `["api","web"]`, then with `["api"]`, and expect one repo folder.
  - `the file is not git-ignored`: `git check-ignore` exits 1 after `writeWorkspaceGitignore`.
- [ ] **Step 2: Run them and confirm they fail.**
- [ ] **Step 3: Implement it** and call it from init.
- [ ] **Step 4: Run the test and `test/workspace-code-dir-init.test.mjs`.** Expected: PASS.
- [ ] **Step 5: Commit**: `feat(core): write a multi-root .code-workspace for each workspace`

### Task 9: Docs and the full gate

**Files:**
- Modify: the workspace layout docs (`grep -rln "worktree" docs/*.md docs/**/*.md`; at least `docs/concepts.md` and `docs/workspace-lifecycle.md` if they show the tree) and the workspace-repo README template under `apps/cli/infra/templates/workspace-repo/`. Show the `code/` folder, say to open `<workspace>.code-workspace` in VS Code, Cursor or Windsurf, and note that Claude Code desktop's Changes pane shows only the session folder's repo.
- Add: a changeset (`pnpm changeset`, minor for `werkmeister-core` and the CLI)

- [ ] **Step 1: Update the docs and the template.** Use rendered Mermaid for any layout diagram (no box-drawing art), and run the stock-phrase check from `docs/docs-style.md`.
- [ ] **Step 2: Run the full gate:** `pnpm build && pnpm typecheck && pnpm test && pnpm lint && pnpm docs:check`. Expected: all green.
- [ ] **Step 3: Commit**: `docs: workspace repos live under code/`
