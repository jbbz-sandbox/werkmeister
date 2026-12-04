# Per-project issue trackers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every workspace takes its tickets from a project in `projects:`. Each Jira project carries its own site, login and token. There is no machine-wide tracker, and projects are managed with `werkmeister project …` and setup's section 5.

**Architecture:** `projects.ts` owns the project model, its parsing and its config writes. A new `jira_auth.ts` resolves one project's Jira credentials (per-site token in `secrets.env`, guarded env override). `issue_tracker.ts` resolves a project with no machine fallback. A new `migrate.ts` step converts old configs and stamps `project:` into workspaces; setup and `machine config` call it. The CLI gets a `project` noun, and the triage scripts read credentials through `werkmeister project env`.

**Tech Stack:** TypeScript (werkmeister-core, apps/cli, apps/werkmeister-mcp), node:test (`packages/werkmeister-core/test/*.mjs`), vitest (`apps/cli`), Python (triage scripts, pytest).

**Spec:** `docs/superpowers/specs/2026-12-03-per-project-issue-trackers-design.md`

## Global Constraints

- Token env name: `JIRA_API_TOKEN_<SITE>`, where `<SITE>` is the site URL's host, upper-cased, with every non-alphanumeric character replaced by `_` (`https://jory.atlassian.net` → `JIRA_API_TOKEN_JORY_ATLASSIAN_NET`).
- No token is ever written to `config.yaml`.
- Every Jira project requires `site` (https URL, stored without a trailing slash), `email` and a token. The claude-CLI / Atlassian MCP fallback is removed.
- Project names: `^[a-z0-9]+(-[a-z0-9]+)*$` (unchanged).
- A migrated machine tracker becomes the project `main`.
- `overrides.werkmeister_issues_project` stays a Jira key.
- Removed settings: `overrides.issue_tracker`, `overrides.issue_statuses` (and its flat alias keys), the `jira:` block, `JIRA_API_TOKEN`.
- Errors that ask for a project end with `werkmeister project add` or `--project <name>`, whichever applies.
- Prose and comments follow the repo's naming check (`pnpm name:check`), formatting (`npx biome check --write`) and changesets (one `.changeset/*.md`, package `"werkmeister"`, `minor`).

## Review Focus

1. **Site URLs written differently** (`https://Jory.atlassian.net/`, `jory.atlassian.net`, `http://…`) should name the same token and match the same env override. Task 1 normalizes, and its tests cover these cases.
2. **A second project on a site that already has a token** must not ask for the token again, and must not overwrite it. This is tested in Task 5.
3. **A workspace whose `project:` was deleted from config by hand:** commands fail naming the missing project and `werkmeister project add`. Today it silently falls back to the machine tracker. This is tested in Task 3.
4. **Migration run twice**, or on a machine that already has a default project (the author's own: `werkmeister` is `jira SW`, `default: true`, plus a `jira:` block), changes nothing the second time and never creates a second default. This is tested in Task 6.
5. **`JIRA_BASE_URL` exported for site A while acting for a project on site B** must not use the env credentials. This is tested in Task 2.

---

### Task 1: Project model — per-site Jira, optional scopes, token name

**Files:**
- Modify: `packages/werkmeister-core/src/projects.ts` (`Project`, `parse`)
- Modify: `packages/werkmeister-core/src/issue_trackers/types.ts` (`TrackerScope`)
- Test: `packages/werkmeister-core/test/projects-site.test.mjs` (new)

**Interfaces:**
- Produces:
  - `TrackerScope` gains `site?: string` and `email?: string`. `project` (the Jira key) stays optional.
  - `normalizeSite(raw: string): string | null`: `https://<lower-host>` with no path or trailing slash; null when not a URL or host.
  - `jiraTokenName(site: string): string`, as in Global Constraints.
  - `isCatchAll(p: Project): boolean`: Jira with no key, or GitHub with neither `org` nor `repos`.

- [ ] **Step 1: Write the failing tests**

```js
test("jira projects need site and email; the key is optional", () => {
  // via withSandboxHome({ config }) + loadProjects()/projectProblems()
  // { id: jira, project: SW }                      → problem "tracker.site must be the Jira site URL"
  // { id: jira, site: https://x.atlassian.net, project: SW } → problem "tracker.email …"
  // { id: jira, site: https://X.atlassian.net/, email: a@b.c } → valid, scope.site === "https://x.atlassian.net", no scope.project
});
test("github projects take org, repos, both or neither; a board needs org", () => {
  // { id: github } valid and isCatchAll; { id: github, repos: [a/b] } valid; { id: github, board: {id: 3, ready: Ready} } → problem "board needs tracker.org"
});
test("normalizeSite and jiraTokenName", () => {
  assert.equal(normalizeSite("jory.atlassian.net"), "https://jory.atlassian.net");
  assert.equal(normalizeSite("https://Jory.atlassian.net/"), "https://jory.atlassian.net");
  assert.equal(normalizeSite("http://jory.atlassian.net"), "https://jory.atlassian.net");
  assert.equal(normalizeSite("not a url"), null);
  assert.equal(jiraTokenName("https://jory-group.atlassian.net"), "JIRA_API_TOKEN_JORY_GROUP_ATLASSIAN_NET");
});
```

- [ ] **Step 2: Run** `cd packages/werkmeister-core && npm run build && node --test test/projects-site.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** the three functions in `projects.ts`, and the parse changes: a Jira site goes through `normalizeSite`; an email must contain `@`.
- [ ] **Step 4: Run** the new test plus `test/projects-resolution.test.mjs`, after adding `site`/`email` to that test's Jira fixtures. Expected: PASS.
- [ ] **Step 5: Commit** `feat(projects): per-site Jira projects, optional scopes`.

### Task 2: Per-project Jira credentials; remove the MCP fallback

**Files:**
- Create: `packages/werkmeister-core/src/jira_auth.ts`
- Modify: `packages/werkmeister-core/src/jira-rest.ts` (`jiraCreds` and every exported call that uses it)
- Modify: `packages/werkmeister-core/src/issue_trackers/jira.ts` (`jiraBrowseUrl`, `jiraSiteRef`, `jiraSitePhrase`, fetch/update/checkAuth fallbacks, lines ~48–70, ~320–500)
- Modify: `packages/werkmeister-core/src/global_config.ts` (delete `loadJira`, `JiraSettings` usages)
- Modify: `packages/werkmeister-core/src/fixture_workspace.ts` (fake Jira: write a Jira project with `site` = the fake's URL, and its per-site token to the fixture `secrets.env`)
- Test: `packages/werkmeister-core/test/jira-auth.test.mjs` (new); update the existing Jira tests that set `jira:` config

**Interfaces:**
- Consumes: `normalizeSite`, `jiraTokenName` (Task 1).
- Produces:
  - `jiraCredsFor(scope: TrackerScope): JiraCreds | null` in `jira_auth.ts` (`JiraCreds` stays `{ baseUrl, email, token }` from `jira-rest.ts`). It reads the site's token from `secrets.env`. `JIRA_BASE_URL` / `JIRA_EMAIL` / `JIRA_API_TOKEN` are used only when `normalizeSite(JIRA_BASE_URL) === scope.site`.
  - `missingJiraAuth(projectName: string, site: string | undefined): string`: the one failure message. It names the project, the site and `werkmeister project add`.
  - Every `jira-rest.ts` export that called `jiraCreds()` takes `scope: TrackerScope` as its first parameter.
  - `jiraBrowseUrl(key: string, scope: TrackerScope): string | null`.
  - `jiraTracker(scope, projectName)` passes `scope` to every REST call. With no credentials, it throws `missingJiraAuth(...)`; `checkAuth` returns `{ ok: false, reason: "no API token for <site>", fix: "werkmeister project add <name>" }`. `jiraSiteRef`, `jiraSitePhrase` and every `claude -p` / Atlassian MCP path are deleted.

- [ ] **Step 1: Write the failing tests** in `jira-auth.test.mjs`:
  - `jiraCredsFor` reads `JIRA_API_TOKEN_JORY_ATLASSIAN_NET` for `site: https://jory.atlassian.net`.
  - Env override for the same site wins; env override for `https://other.atlassian.net` is ignored (Review Focus 5).
  - No token → null, and `tracker.fetchIssue` rejects with a message matching `/no Jira API token for https:\/\/jory\.atlassian\.net.*werkmeister project add/`.
  - With `startFakeJira`, a project on the fake's site fetches an issue over REST.
- [ ] **Step 2: Run** `npm run build && node --test test/jira-auth.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** `jira_auth.ts`, thread `scope` through `jira-rest.ts` and `jira.ts`, delete the fallback and `loadJira`. Fix every compile error by passing the acting project's scope.
- [ ] **Step 4: Run** `npx tsc --noEmit -p .` (core, cli, mcp, vscode), then `node --test test/jira-*.test.mjs test/issue-*.test.mjs`. Expected: PASS. Same failures as `main` elsewhere.
- [ ] **Step 5: Commit** `feat(jira): credentials per project site; drop the Atlassian MCP fallback`.

### Task 3: Project resolution without a machine tracker

**Files:**
- Modify: `packages/werkmeister-core/src/issue_tracker.ts` (`projectFor`, `defaultProject`, `issueTracker`, `projectForIssue`, delete `loadIssueTracker` and the `REGISTRY` fallback)
- Modify: `packages/werkmeister-core/src/issue_status.ts` (drop `overrides.issue_statuses` and the flat aliases; statuses come only from the project)
- Modify: the display callers: `issueLink` in `issue_tracker.ts`, `packages/werkmeister-vscode/src/view.ts` (~284), `packages/werkmeister-core/src/issues_report.ts`, `apps/werkmeister-dashboard/src/prs-ui.tsx`
- Modify: `werkmeister_issues_project` resolution in `issue_trackers/jira.ts` (~375)
- Modify: `githubIssueRepos` in `issue_trackers/github.ts`: with `scope.org` and no `repos`, return `registryRepoSlugs()` filtered to that owner (it currently prefixes every registry repo with the org)
- Test: `packages/werkmeister-core/test/projects-resolution.test.mjs` (extend), `test/issue-tracker.test.mjs` (move its config to a `projects:` entry)

**Interfaces:**
- Consumes: `isCatchAll` (Task 1).
- Produces:
  - `class ProjectError extends WorkspaceError`.
  - `issueTracker(at?: TrackerAt): IssueTrackerStrategy` throws `ProjectError` when no project fits.
  - `issueTrackerOrNull(at?: TrackerAt): IssueTrackerStrategy | null` for display callers.
  - `resolveProject(at: TrackerAt): Project` is the one resolver: recorded or named project, else the scope match (specific beats catch-all; two specific matches → `ProjectError` naming them and `--project`; catch-alls only → the default, else the same error), else the default, else the only project.
  - `werkmeisterIssuesScope(): TrackerScope | null`: the project whose key equals `overrides.werkmeister_issues_project`, else the default Jira project, with that key.

- [ ] **Step 1: Write the failing tests:**
  - `acme` (`jira`, key `AC`, site A) and `main` (catch-all, site A, default): `"AC-3"` → `acme`; `"ZZ-1"` → `main`.
  - Two specific projects with key `SW` on sites A and B: `"SW-1"` throws `/SW-1.*(sw-a|sw-b).*--project/`.
  - `project: gone` with no such project throws `/project "gone" is not in projects:.*werkmeister project add/` (Review Focus 3).
  - No projects: `issueTracker({text: "X-1"})` throws `/werkmeister project add/`, and `issueTrackerOrNull` returns null.
  - `issueStatuses` for a workspace ignores `overrides.issue_statuses`.
  - `githubIssueRepos({ org: "acme" })` with clones `web` → `acme/web` and `api` → `other-co/api` (`cloneOrigins` fixture) returns `["acme/web"]`.
- [ ] **Step 2: Run** `npm run build && node --test test/projects-resolution.test.mjs test/issue-tracker.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** the resolution and the callers. Display callers switch to `issueTrackerOrNull` and render no link on null.
- [ ] **Step 4: Run** the same tests, then typecheck core, cli, mcp, dashboard and vscode. Expected: PASS.
- [ ] **Step 5: Commit** `feat(projects): resolve every ref to a project; no machine tracker`.

### Task 4: Config writes for projects

**Files:**
- Modify: `packages/werkmeister-core/src/projects.ts`
- Test: `packages/werkmeister-core/test/projects-write.test.mjs` (new)

**Interfaces:**
- Consumes: `parse` (Task 1), `global_config.save`, `writeSecret`.
- Produces:
  - `addProject(name: string, raw: Record<string, unknown>, opts?: { token?: string }): Project`. It validates through `parse` and refuses a duplicate name. It writes `token` to `jiraTokenName(site)` only when the site has none. The first project gets `default: true`.
  - `removeProject(name: string): void`. It throws `ProjectError` listing `workspacesUsingProject(name)` when there are any. It never removes a token. When no other project uses that token, it says so through the reporter.
  - `setDefaultProject(name: string): void` moves `default: true`.
  - `workspacesUsingProject(name: string): string[]` lists workspace folder names under `workspacesRoot()` whose `workspace.yml` has `project: <name>`.
  - `siteHasToken(site: string): boolean`.

- [ ] **Step 1: Write the failing tests:** the first add becomes the default; a duplicate refuses; a second Jira project on the same site leaves the token untouched (Review Focus 2); remove refuses with a workspace using it (seed a `workspace.yml` with `project: acme`); `setDefaultProject` leaves exactly one default.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(projects): add, remove and default in config.yaml`.

### Task 5: `werkmeister project` command and MCP tools

**Files:**
- Create: `apps/cli/src/commands/project.ts`, `apps/cli/src/commands/project.help.md`
- Modify: `apps/cli/src/main.ts` (`NOUNS.project`, the `project list|add|remove|default|env` specs, grouped like `issue …` at ~1730)
- Modify: `apps/werkmeister-mcp/src/workspace_tools.ts` (tools `project-list`, `project-add`, `project-remove`, `project-default`; `project-add` takes no token and refuses a Jira site without one, naming the CLI)
- Modify: `apps/werkmeister-mcp/output-schema.test.mjs` (schemas for the new tools)
- Test: `apps/cli/src/commands/__tests__/project.test.ts` (new)

**Interfaces:**
- Consumes: Task 4's functions; `jiraCredsFor` (Task 2) for the live check; `../lib/wizard.js` `prompt` / `confirm` (secret prompt: `prompt(label, "", { secret: true })`).
- Produces:
  - CLI `project list [--json]`. JSON is `[{ name, tracker, site?, email?, key?, org?, repos?, board?, default }]`.
  - `project add [name] [--jira-site] [--email] [--key] [--github-org] [--repo …] [--board-id] [--ready] [--default]`.
  - `project remove <name>`.
  - `project default <name>`.
  - `project env <name>` prints `export JIRA_BASE_URL=…`, `export JIRA_EMAIL=…` and `export JIRA_API_TOKEN=…`, single-quoted, for a Jira project, and fails for a GitHub one.
  - The interactive add verifies a new token with `GET /rest/api/3/myself` before saving, and saves nothing on failure.

- [ ] **Step 1: Write the failing tests:** `project add acme --jira-site … --email … --key AC` with the token prompted asks for the token once, and a second add on the same site doesn't ask (Review Focus 2, CLI level); `project list --json` shape; `project env` output for a Jira project and its refusal for GitHub; `project remove` with a using workspace exits 1 and lists it.
- [ ] **Step 2: Run** `cd apps/cli && npx vitest run src/commands/__tests__/project.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the command, the registration and the MCP tools.
- [ ] **Step 4: Run** the same test, the MCP `node --test output-schema.test.mjs` and typecheck. Expected: PASS.
- [ ] **Step 5: Commit** `feat(cli): werkmeister project list|add|remove|default|env`.

### Task 6: Migration

**Files:**
- Modify: `packages/werkmeister-core/src/migrate.ts` (new `projectsStep(checkOnly: boolean): Step`, added to `migrate()`'s steps)
- Modify: `apps/cli/src/commands/setup.ts` (`configureMachine` runs `projectsStep(false)` before `gc.loadForWrite()`, and prints its `detail` when it changed something), `apps/cli/src/commands/config.ts` (runs it before rebuilding the YAML; `--check` runs `projectsStep(true)`)
- Test: `packages/werkmeister-core/test/migrate-projects.test.mjs` (new)

**Interfaces:**
- Consumes: Task 1 (`jiraTokenName`, `normalizeSite`), Task 4 (`addProject` or a raw config edit), `writeWorkspaceConfig(dir, { project })` from `workspace_init.ts`, the old tracker logic (inline the removed `loadIssueTracker`: `overrides.issue_tracker`, default `jira`).
- Produces: `projectsStep(checkOnly: boolean): Step`, label `config projects`. It follows the spec's migration rules 1–5 in order, and its detail lists each change. With `checkOnly`, it reports `would …` and writes nothing.

- [ ] **Step 1: Write the failing tests**, each from a seeded config, secrets and workspaces (`withSandboxHome` plus workspace folders under its `workspaces_root`):
  - **The author's machine:** `jira:` (site, email), `JIRA_API_TOKEN`, `projects.werkmeister` (`jira SW`, default), one workspace on `SW-1` with no `project:`. After the step, `werkmeister` has site and email, `JIRA_API_TOKEN_JORY_GROUP_ATLASSIAN_NET` is set, `JIRA_API_TOKEN` is gone, the workspace has `project: werkmeister`, there's no `main`, `jira:` and `overrides.issue_tracker` are removed, and `werkmeister_issues_project` is kept.
  - **No `projects:`** (GitHub tracker, `issue_statuses: {in_review: Review}`): it creates `main`, `{id: github}`, default, carrying `issue_statuses`, and stamps every workspace `project: main`.
  - **A workspace outside every scope with an existing default:** it creates `main` (not default) and stamps that workspace `project: main`.
  - **A Jira machine with no `jira:` block:** it creates `main` and stamps the workspaces, and the step's detail names `werkmeister project add`.
  - **Idempotency:** a second run reports no change (Review Focus 4), and `checkOnly` writes nothing.
- [ ] **Step 2: Run** `npm run build && node --test test/migrate-projects.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.** A project created by migration may be incomplete (a Jira `main` with no site). Write it raw, without `parse`, so `loadProjects` reports it as invalid with the step's message.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(migrate): machine tracker to projects, workspaces stamped`.

### Task 7: Setup section 5 becomes "Projects"

**Files:**
- Modify: `apps/cli/src/commands/setup.ts`: section 5 (~290–350) and its header comment. Remove the tracker prompt, the Jira credential prompts, `jiraToken`/`jiraBlock` and the `jira`/`issue_tracker` keys in the config write (~480–500).
- Modify: `packages/werkmeister-core/src/machine_setup.ts` (~1160–1210, ~2495): the Jira verify step becomes one sign-in step per project (reuse each tracker's `checkAuth`); `--check` lists them.
- Test: `apps/cli/src/lib/__tests__/setup_steps.test.ts` (extend), plus the setup wizard test that covers section 5

**Interfaces:**
- Consumes: Task 5's interactive add, exported from `apps/cli/src/commands/project.ts` as `interactiveAdd(): Promise<string | null>` (the project name, or null when skipped); `loadProjects`.
- Produces: section 5 prints one line per project (`name  jira SW @ jory.atlassian.net  default`), then asks `Add a project?` in a loop. With no projects it says workspaces need one. `--yes` adds none and warns when there are none.

- [ ] **Step 1: Write the failing tests:** a non-interactive setup with no projects warns `/no projects.*werkmeister project add/`; with projects it lists them; the written config has no `jira:` and no `overrides.issue_tracker`; `--check` shows one sign-in line per project.
- [ ] **Step 2: Run** the setup tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the setup tests and typecheck. Expected: PASS.
- [ ] **Step 5: Commit** `feat(setup): section 5 manages projects`.

### Task 8: Triage and next-wave credentials, docs, changeset

**Files:**
- Modify: `plugins/werkmeister/skills/triage/jira_creds.py`. It reads only `JIRA_BASE_URL` / `JIRA_EMAIL` / `JIRA_API_TOKEN`, and the exit message says `eval "$(werkmeister project env <project>)"`.
- Modify: `plugins/werkmeister/skills/triage/test_jira_creds.py`, `plugins/werkmeister/skills/triage/SKILL.md` and `plugins/werkmeister/skills/next-wave/SKILL.md`. They run `eval "$(werkmeister project env <project>)"` before the scripts.
- Modify: `docs/configuration.md` (projects section, removed keys, `project` command), `docs/issue-trackers.md` (adding projects, one token per site, no MCP fallback), `docs/third-party.md` (Jira and GitHub rows), `apps/cli/src/main.ts` (`NOUNS.issue` description no longer says "this machine's issue tracker").
- Create: `.changeset/per-project-trackers.md` (`"werkmeister": minor`).
- Test: `test_jira_creds.py`

- [ ] **Step 1: Write the failing test:** `jira_creds()` with no env exits with a message containing `werkmeister project env`, and with env it returns the triple.
- [ ] **Step 2: Run** `cd plugins/werkmeister/skills/triage && python3 -m pytest test_jira_creds.py`. Expected: FAIL.
- [ ] **Step 3: Implement**, and update the docs and the changeset.
- [ ] **Step 4: Run** the pytest, `pnpm name:check`, `npx biome check .`, and the full `pnpm turbo run typecheck build test --continue`. Compare failures with `main`: only the known machine-local ones may remain.
- [ ] **Step 5: Commit** `docs: per-project trackers; triage reads project env`.
