# Workspace repo choices in machine setup — design

Status: draft · 2026-12-04

## Intent

The `Workspace config repo (owner/repo)` question in `werkmeister machine setup` (step 1) offers
`<owner>/sandbox-workspace` for the GitHub login and each of its orgs (`githubOwners()` with
`WORKSPACE_ROOT_REPO` appended).
- Those options are guesses: on the reporting machine, two of the three did not exist, and the
  real repos were missing from the list.
- The configured repo (`overrides.workspace_repo: jbbz-sandbox/werkmeister-workspace`) is not in
  the list either, so the picker preselects the first guess. Pressing Enter would quietly switch
  to a repo that doesn't exist.
- Setup never creates the repo. A missing one is reported, and workspaces fall back to plain
  folders.

## Goals

- The configured repo is listed first, marked current and preselected.
- The list offers workspace repos that exist under the login and its orgs, whatever their name.
- For an owner that has none, setup offers to create one and asks for confirmation before
  creating it.

## Non-goals

- Renaming the local clone (`<repos_root>/sandbox-workspace`). It stays as it is.
- Migrating or editing existing workspace repos. Their stale `.claude/settings.json` hook is
  harmless, because workspace init writes its own hooks.
- Non-interactive runs: they keep using the configured repo, else the gh default, and never
  create a repo.

## Approaches

- **(a) Chosen by the person:** list the current repo and the existing repos, plus "Create
  `<owner>/werkmeister-workspace`" for each owner that has none, then Other. Creating needs a
  yes to a confirmation.
- (b) List the current repo and the existing repos only, and print the `gh repo create` command
  when none fits. Rejected: a new machine or org gets no help, and setup still can't finish
  unattended.

## Design

- **Recognizing a workspace repo.**
  - Run one `gh repo list <owner> --json nameWithOwner,pushedAt` per owner, keeping names
    ending in `workspace`.
  - For each, read the README's first lines with `gh api` and keep the repo only if it contains
    `The workspace-root repo for`, the line both existing repos and the new scaffold start with.
  - When gh fails, the list falls back to the current repo plus Other, as it does today with no
    gh.
- **The list, in this order:**
  - The configured repo, labelled `(current)`, even if it was not found.
  - Every recognized repo, labelled with its last-push date.
  - `Create <owner>/werkmeister-workspace (new, private)` for each owner with no recognized repo.
  - `Other (type it)`.
- **Default.** The configured repo. With none configured, the first recognized repo. With none
  of those, the personal login's Create entry.
- **Creating.**
  - Choosing a Create entry asks: `Create private GitHub repo <slug> with the workspace scaffold?`
    (default no).
  - On yes: `gh repo create <slug> --private`, then push one commit to `main` from a temp
    directory. That commit holds the scaffold shipped in
    `apps/cli/infra/templates/workspace-repo/`: a `README.md` that starts with the marker line,
    and a `.gitignore` with `node_modules/`, `/.env` and `.DS_Store`.
  - The existing clone step then clones it as usual.
  - On no, or a failed create, the question is asked again. A failure prints gh's message.
- **Where.** The choice-building and create logic live in `machine_setup.ts`, next to
  `githubOwners()`, with an injected runner, as the code there already does. The prompt wiring
  goes in `setup.ts`.

## Left to the builder

The exact labels, how the README check reads its first lines, and test layout.
