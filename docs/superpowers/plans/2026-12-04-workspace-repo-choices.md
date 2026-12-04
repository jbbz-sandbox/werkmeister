# Workspace repo choices Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The `Workspace config repo (owner/repo)` question in `machine setup` lists the configured repo first and preselected, then the workspace repos that actually exist, then a confirmed "Create" for each owner that has none, then Other.

**Architecture:**
- Core (`machine_setup.ts`) builds the choices from `gh` through an injected `Runner`, and can create a repo from a scaffold in `apps/cli/infra/templates/workspace-repo/`.
- The CLI wizard learns choice labels, so a value can show as `… (current)`.
- A small CLI helper runs the pick, confirm and create loop, and `setup.ts` calls it.

**Tech Stack:** TypeScript (ESM). The CLI uses vitest. Build core before running CLI tests: `corepack pnpm --filter werkmeister-core build`.

**Spec:** `docs/superpowers/specs/2026-12-04-workspace-repo-choices-design.md`

## Global Constraints

- **README marker line:** `The workspace-root repo for`.
- **Repo name filter:** a recognized repo's name ends in `workspace`.
- **Create:**
  - Entry label: `Create <owner>/werkmeister-workspace (new, private)`.
  - Confirm text: `Create private GitHub repo <slug> with the workspace scaffold?`, default no.
  - The new repo's name is `werkmeister-workspace`.
- **Labels:** the current repo is `<slug> (current)`; a recognized repo is `<slug> (pushed YYYY-MM-DD)`.
- **Never create a repo:** a non-interactive run, or a declined confirm.
- **When gh fails:** the choices are only the configured repo (if any), plus Other.
- Every commit ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **The configured repo isn't found on GitHub** (renamed, or no access). It is still listed first and preselected, labelled current. Test in Task 2.
2. **An org with many repos.** That's one `gh repo list` per owner, plus a README read only for names ending in `workspace`. Test in Task 2: no README call for other names.
3. **The create succeeds but the push fails.** The repo exists empty, so the clone step would fail. Expected: the helper reports gh's or git's message, and the question is asked again. The empty repo now exists, so the person can pick Other and type it, or delete it. Test in Task 3.
4. **The person types a slug through Other.** An answer that is a Create entry, typed or picked, still goes through the confirm. Any other typed slug is taken as it is, and is never created. Test in Task 3.
5. **A configured repo is also recognized.** It is listed once, as current. Test in Task 2.

---

### Task 1: Wizard choice labels

**Files:**
- Modify: `apps/cli/src/lib/wizard.ts`.
  - `WizardField` gains `labels?: Record<string, string> | null`.
  - `fieldsOf` reads it from `ui["ui:enumNames"]`, zipped with the field's choices.
  - `pickFromChoices` uses `name: field.labels?.[c] ?? c` for both single-select and checkbox items.
- Test: `apps/cli/src/lib/__tests__/wizard_choices.test.ts`.

**Interfaces:**
- Produces: a `PromptSpec` with `choiceLabelsFn` shows those labels in the terminal picker. The value returned is unchanged.

- [ ] **Step 1: Write the failing test.**
  - Name: `a select shows each choice's label and returns its value`.
  - A field whose choices are `["a/x", "b/x"]`, with labels `{"a/x": "a/x (current)"}`.
  - Assert the select config's choices have names `["a/x (current)", "b/x", "Other (type it)"]`, and that picking `"a/x"` returns `"a/x"`.
- [ ] **Step 2: Run it to see it fail.** Command: `cd apps/cli && corepack pnpm vitest run src/lib/__tests__/wizard_choices.test.ts`. Expected: FAIL on the names.
- [ ] **Step 3: Implement the change.**
- [ ] **Step 4: Run it to see it pass.** Same command. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(wizard): a terminal picker shows choice labels`.

### Task 2: Finding and creating workspace repos (core)

**Files:**
- Modify: `packages/werkmeister-core/src/machine_setup.ts`, next to `githubOwners`.
- Create: `apps/cli/infra/templates/workspace-repo/README.md` and `apps/cli/infra/templates/workspace-repo/gitignore`.
  - The `gitignore` file is stored without its dot so npm packs it; it is written as `.gitignore`.
  - The README starts `# werkmeister-workspace`, then `The workspace-root repo for werkmeister workspaces.`, then a short paragraph adapted from the existing repos' README: what lives on a feature branch, and that `werkmeister workspace new` makes each workspace a worktree of it.
  - The `.gitignore` contains `node_modules/`, `/.env` and `.DS_Store`.
- Test: `apps/cli/src/lib/__tests__/setup_steps.test.ts`, with the file's `fakeRunner`.

**Interfaces:**
- Produces:
  ```ts
  export const WORKSPACE_REPO_MARKER = "The workspace-root repo for";
  export const NEW_WORKSPACE_REPO = "werkmeister-workspace";
  export interface WorkspaceRepoChoices {
    choices: string[];              // slugs, in display order
    labels: Record<string, string>; // slug → label
    create: string[];               // slugs that are Create entries
    default: string;                // preselected slug, "" when none
  }
  export function workspaceRepoChoices(current: string, runner?: Runner): WorkspaceRepoChoices;
  export function createWorkspaceRepo(slug: string, runner?: Runner): { ok: boolean; detail: string };
  ```
- `workspaceRepoChoices`:
  - Owners come from `githubOwners(runner)`.
  - For each owner, run `gh repo list <owner> --limit 1000 --no-archived --json nameWithOwner,pushedAt`, parse the JSON, and keep names matching `/workspace$/i`.
  - For each kept repo, run `gh api repos/<slug>/readme -H Accept:application/vnd.github.raw`, and keep it when the output includes the marker.
  - Order, defaults and labels are as in the spec.
- `createWorkspaceRepo`:
  - Run `gh repo create <slug> --private`.
  - Make a temp dir and copy the template into it (`gitignore` becomes `.gitignore`).
  - Then run `git -C <tmp> init -q -b main`, `git -C <tmp> add -A`, `git -C <tmp> commit -q -m "chore: workspace-root scaffold (README, gitignore)"`, then `git -C <tmp> push -q <workspaceRepoUrl(slug)> main`.
  - Remove the temp dir in `finally`.
  - The first failing command returns `{ok: false, detail: "<cmd>: <output>"}`.
  - The template is found under `sourceInfraRoot()/templates/workspace-repo`.

- [ ] **Step 1: Write the failing tests** in a `describe("workspaceRepoChoices")` and a `describe("createWorkspaceRepo")`.
  - `lists the current repo first even when gh cannot see it`:
    - Setup: no gh, current `acme/ws`.
    - Assert choices `["acme/ws"]`, label `acme/ws (current)`, default `acme/ws`, create `[]`.
  - `offers recognized repos with their push date and a create entry for an owner without one`:
    - Setup: owners octocat and acme.
      - acme lists `ws-workspace` (README has the marker, pushed `2026-11-26T…`), `tools-workspace` (README without the marker) and `api` (not read).
      - octocat lists nothing.
    - Assert choices `["acme/ws-workspace", "octocat/werkmeister-workspace"]`.
    - Assert labels `acme/ws-workspace (pushed 2026-11-26)` and `Create octocat/werkmeister-workspace (new, private)`.
    - Assert create `["octocat/werkmeister-workspace"]` and default `acme/ws-workspace`.
    - Assert no runner call reads `repos/acme/api/readme`.
  - `a configured repo that is also recognized is listed once, as current`.
  - `with nothing configured or found, the default is the login's create entry`.
  - `createWorkspaceRepo creates, commits the scaffold and pushes main`:
    - Use a recording runner that answers 0 for everything.
    - Assert the call order: gh create with `--private`, then git init, add, commit, push to the slug's URL.
    - Assert the temp dir held `README.md` (starting with the marker line) and `.gitignore` when `add` ran. Check this inside the runner.
  - `createWorkspaceRepo stops at the first failure and names it`: gh create returns `[1, "name already exists"]`. Assert `ok` is false, the detail includes `name already exists`, and no git call ran.
- [ ] **Step 2: Run them to see them fail.** Command: `corepack pnpm --filter werkmeister-core build && cd apps/cli && corepack pnpm vitest run src/lib/__tests__/setup_steps.test.ts`. Expected: FAIL, the functions are not exported.
- [ ] **Step 3: Implement the two functions and the template.**
- [ ] **Step 4: Run them to see them pass.** Same command. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(setup): find existing workspace repos, and create one from a scaffold`.

### Task 3: The setup question uses them

**Files:**
- Create: `apps/cli/src/lib/workspace_repo_pick.ts`.
- Modify: `apps/cli/src/commands/setup.ts`, lines 146–180. Replace `withChoices`, the `owners`-based `ghPrompts` and `ghDefault` with the helper. The non-interactive branch uses `loadWorkspaceRepo(cfg) || defaultWorkspaceRepo()` and never creates.
- Modify: `apps/cli/src/commands/setup.help.md` and `docs/configuration.md` where they describe this question. Find them with `grep -rn "workspace_repo\|Workspace config repo" docs apps/cli/src/commands/*.md`.
- Create: `.changeset/workspace-repo-choices.md` (patch, `werkmeister`).
- Test: `apps/cli/src/lib/__tests__/workspace_repo_pick.test.ts`.

**Interfaces:**
- Consumes: Task 1's labels and Task 2's `workspaceRepoChoices` and `createWorkspaceRepo`.
- Produces:
  ```ts
  export async function pickWorkspaceRepo(opts: {
    current: string;
    runner?: Runner;
    ask: (spec: PromptSpec, def: string) => Promise<string>; // one wizard question
    confirm: (q: string, def: boolean) => Promise<boolean>;
    say: (line: string) => void;                            // warn output
  }): Promise<string>;
  ```
  - It builds the spec from `gc._WORKSPACE_REPO_PROMPT`, with `choicesFn` and `choiceLabelsFn` from the choices, and asks it.
  - When the answer is in `create`, it confirms with the Global Constraints text. On yes it runs `createWorkspaceRepo`: success returns the slug, failure says the detail and asks again. On no it asks again.
  - Any other answer is returned as typed.
  - In `setup.ts`, `ask` is `runWizard([spec], r = {}, () => def)` returning `r.workspace_repo`. `confirm` is the existing `confirm`, and `say` is `warn`.
  - The existing "gh could not name your GitHub account" warning stays, and shows when the choices have no owner-derived entries.

- [ ] **Step 1: Write the failing tests,** with fake `ask`, `confirm` and runner.
  - `a picked create entry is created after a yes`: `ask` returns `octocat/werkmeister-workspace`, and `confirm` gets the exact text and returns true. Assert the gh create call and the returned slug.
  - `a declined create asks again`: the first ask picks the create entry and confirm returns false; the second ask returns `acme/ws-workspace`. Assert no gh create call and the result `acme/ws-workspace`.
  - `a failed create says why and asks again`: gh create succeeds and the push fails with `[1, "denied"]`. Assert `say` got a line containing `denied`, then the second answer is returned.
  - `a typed slug outside the list is returned with no confirm and no create`: `ask` returns `acme/other`. Assert it is returned, `confirm` was not called, and no gh create ran.
  - `the current repo is the preselected default`: assert `ask` received def `jbbz-sandbox/werkmeister-workspace` and labels mark it current.
- [ ] **Step 2: Run them to see them fail.** Command: `cd apps/cli && corepack pnpm vitest run src/lib/__tests__/workspace_repo_pick.test.ts`. Expected: FAIL, the module is missing.
- [ ] **Step 3: Implement the helper, wire `setup.ts`, update the docs, and add the changeset.**
- [ ] **Step 4: Verify.**
  - The new test passes, and `setup_steps.test.ts` and `wizard_choices.test.ts` still pass.
  - `corepack pnpm turbo run build --filter=werkmeister && corepack pnpm biome check --diagnostic-level=error . && corepack pnpm docs:check && corepack pnpm name:check` is clean.
- [ ] **Step 5: Commit.** Message: `feat(setup): the workspace repo question lists real repos, current first, and can create one`.
