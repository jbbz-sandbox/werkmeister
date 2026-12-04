# Vendor ponytail into workspaces — design

Status: approved · 2026-12-04

## Intent

Workspace contracts use two ponytail skills:
- `w9r-implement` loads `ponytail` before any code is written.
- The ICM review step runs `ponytail:ponytail-review`.

Today both come from the ponytail plugin. Setup offers it as an optional global install, and every
devcontainer installs it. A workspace on a machine without the plugin loses the coding rules, and
its review falls back to a hand review (SW-1416). The workspace should carry what it uses, so no
machine-wide install is needed.

## Goals

- Every new workspace has the two skills, with no install step.
- Pinned to an upstream commit, with the MIT notice kept.
- Setup and devcontainers stop installing the plugin.

## Non-goals

- The plugin's hooks (the SessionStart banner, statusline, task board, levels tracker). Contracts
  invoke the skill, so they don't need them.
- The other plugin skills (`ponytail-audit`, `-debt`, `-gain`, `-help`).
- Uninstalling the plugin from machines that have it.

## Approaches

- **A (chosen):** copy both skills into `apps/cli/infra/skills/` as `w9r-ponytail` and
  `w9r-ponytail-review`. The existing entry-skill projection copies them into every workspace,
  and `skills sync` refreshes and prunes them (the `w9r-` prefix is managed). The prefix also
  avoids a clash with the plugin's `ponytail:` names.
- B: copy them as archetype skills (`infra/archetype-skills/`). Rejected: those reach only the
  workspaces whose archetype lists them, and every workspace writes code.
- C: keep the plugin and install it per workspace (project-scope plugin install). Rejected: it
  is still a network install per workspace, and it brings the hooks.

## Design

- **Files.** `apps/cli/infra/skills/w9r-ponytail/SKILL.md` and
  `apps/cli/infra/skills/w9r-ponytail-review/SKILL.md` are copied from DietrichGebert/ponytail at
  `96608e078b2d5ea607c5c3b8b5a54d1c1fba6846` (v5.3.3), `skills/ponytail/` and
  `skills/ponytail-review/`.
- **Local edits.** Frontmatter `name:` changes to the `w9r-` name. Mentions of `/ponytail` and
  `/ponytail-review` change to the new names. An HTML comment after the frontmatter carries the
  upstream URL, the commit, `Copyright (c) 2026 DietrichGebert`, `MIT License`, and a list of
  the edits. The projection copies `SKILL.md` and, for these two, the `LICENSE` beside it (final review: MIT wants the permission text in every copy). A `LICENSE`
  copy sits beside each in the repo.
- **Record.** `docs/third-party.md` gets a row for the vendored files.
  `apps/cli/infra/skills/README.md` records the commit and local edits, as
  `archetype-skills/README.md` does.
- **Contracts.**
  - `w9r-implement` and `w9r-research` name `w9r-ponytail`.
  - The ICM standards row (`PONYTAIL_ROW` in `strategies/icm.ts`) loses the plugin wording: invoke
    the `w9r-ponytail` skill before any code edit.
  - The ICM implement line (`icm_templates.ts:104`) says the same.
  - The review step runs `w9r-ponytail-review`. The hand-review fallback stays, for a workspace
    initialised before this change.
- **Removed.** `ponytail` leaves `OPTIONAL_PLUGINS` (setup section 7). The devcontainer's
  `claude plugin marketplace add/install ponytail` lines are removed. README and docs that name
  the plugin as part of setup are updated.

## Left to the builder

The exact comment layout and wording of the contract lines, and which snapshot tests need
regenerating.
