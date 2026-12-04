# Vendor ponytail into workspaces Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every workspace gets the two ponytail skills it uses (`w9r-ponytail` and `w9r-ponytail-review`) from this repo, and setup and devcontainers stop installing the ponytail plugin.

**Architecture:** Copy the two upstream `SKILL.md` files into `apps/cli/infra/skills/`. The existing entry-skill projection (`workspace_skills.ts`, which reads every folder there) puts them in each workspace, and `skills sync` manages them by their `w9r-` prefix. The contracts are changed to name them, and the plugin is removed from setup and the devcontainer.

**Tech Stack:** TypeScript (ESM). Core tests use node:test against `dist`, so build core first. CLI tests use vitest.

**Spec:** `docs/superpowers/specs/2026-12-04-vendor-ponytail-design.md`

## Global Constraints

- Upstream: `https://github.com/DietrichGebert/ponytail`, commit `96608e078b2d5ea607c5c3b8b5a54d1c1fba6846` (v5.3.3). The source files are `skills/ponytail/SKILL.md` and `skills/ponytail-review/SKILL.md`. The installed copy is at `~/.claude/plugins/cache/ponytail/ponytail/5.3.3/`.
- License notice text: `Copyright (c) 2026 DietrichGebert`, `MIT License`.
- Skill names: `w9r-ponytail` and `w9r-ponytail-review`.
- The hand-review fallback in the review brief stays (SW-1416).
- Every commit ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **A workspace initialised before this change** has no `w9r-ponytail-review`, yet its re-rendered contracts name it. Expected: the brief's fallback still applies, and `skills sync` adds the new skills. Covered by keeping the fallback test (Task 2).
2. **A machine that still has the plugin installed** has both `ponytail` and `w9r-ponytail` listed. Expected: the contracts name only `w9r-ponytail`, so there is no ambiguity. Task 2's tests assert that no contract says `ponytail:ponytail-review` or a bare `ponytail` skill.
3. **The projected copy carries the license notice.** Task 1's test asserts it is in the projected `SKILL.md`.

---

### Task 1: The two vendored skills

**Files:**
- Create: `apps/cli/infra/skills/w9r-ponytail/SKILL.md` and `LICENSE`
- Create: `apps/cli/infra/skills/w9r-ponytail-review/SKILL.md` and `LICENSE`
- Create: `apps/cli/infra/skills/README.md`, which records the upstream, commit, license and local edits, in the same table form as `apps/cli/infra/archetype-skills/README.md`
- Modify: `docs/third-party.md`, the vendored-files table near line 257
- Test: `packages/werkmeister-core/test/workspace-skills-scope.test.mjs`

- [ ] **Step 1: Write the failing test.**
  - Name: `the vendored ponytail skills project into every workspace, with their MIT notice`.
  - Use the same projection call the file's tests already use. It asserts that the projected skills include `w9r-ponytail` and `w9r-ponytail-review`.
  - Each projected `SKILL.md` has frontmatter `name: <its dir>`, contains `Copyright (c) 2026 DietrichGebert` and `96608e078b2d5ea607c5c3b8b5a54d1c1fba6846`, and contains no `/ponytail ` or `/ponytail-review` command text.
- [ ] **Step 2: Run it to see it fail.** Command: `corepack pnpm --filter werkmeister-core build && node --test packages/werkmeister-core/test/workspace-skills-scope.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Copy the files and apply the local edits from the spec.**
- [ ] **Step 4: Run it to see it pass.** Use the same command. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(skills): vendor ponytail and ponytail-review into workspaces as w9r- skills`.

### Task 2: The contracts name the vendored skills

**Files:**
- Modify: `apps/cli/infra/skills/w9r-implement/SKILL.md` (lines 15 and 88) and `apps/cli/infra/skills/w9r-research/SKILL.md` (line 21)
- Modify: `packages/werkmeister-core/src/strategies/icm.ts`, `PONYTAIL_ROW` (line 67). The row key stays `ponytail`, so `standardsRef` and `rows.includes("ponytail")` keep working.
- Modify: `packages/werkmeister-core/src/strategies/icm_templates.ts`, line 104 and the review step at line 233
- Tests: `strategy-icm-init.test.mjs` (139, 212), `strategy-icm-templates.test.mjs` (656), `strategy-icm-review-brief.test.mjs` (39), `icm-review-fallback.test.mjs`, `harness-claude-md.test.mjs` (46), and the `strategy-jit.snapshot.json` regeneration (use the file's own update path, as its test describes)

- [ ] **Step 1: Change the assertions first.**
  - The standards row matches `/^\| ponytail \| invoke the `w9r-ponytail` skill/m`.
  - The review stage contract names `` `w9r-ponytail-review` `` and never `ponytail:ponytail-review`. The fallback brief text is unchanged.
  - The harness CLAUDE.md names `` `w9r-ponytail` `` in the universal base.
- [ ] **Step 2: Run them to see them fail.** Command: `corepack pnpm --filter werkmeister-core build && node --test packages/werkmeister-core/test/strategy-icm-*.test.mjs packages/werkmeister-core/test/icm-review-fallback.test.mjs packages/werkmeister-core/test/harness-claude-md.test.mjs`. Expected: FAIL on the new names.
- [ ] **Step 3: Edit the contracts, then regenerate the snapshot.**
- [ ] **Step 4: Run them to see them pass,** plus `strategy-jit`. Expected: PASS.
- [ ] **Step 5: Commit.** Message: `feat(contracts): name the vendored w9r-ponytail skills; the plugin is no longer assumed`.

### Task 3: Setup and the devcontainer stop installing the plugin

**Files:**
- Modify: `packages/werkmeister-core/src/machine_setup.ts`. Remove the ponytail entry from `OPTIONAL_PLUGINS` (line 296), and fix the module comment at line 17.
- Modify: `apps/cli/src/commands/setup.ts`, the comment at line 18.
- Modify: `packages/werkmeister-core/src/devcontainer_gen.ts`. Remove lines 55–57 (the marketplace add and plugin install).
- Modify: `README.md` line 218, plus any doc that lists ponytail as a setup plugin (`grep -rn "ponytail" docs/*.md README.md`). Leave research and history docs alone.
- Create: `.changeset/vendor-ponytail.md` (patch, `werkmeister`).
- Tests: `apps/cli/src/lib/__tests__/setup_steps.test.ts` (line 497, `describe.each(["superpowers", "ponytail"])`) and `packages/werkmeister-core/test/devcontainer-gen.test.mjs` (lines 57–60).

- [ ] **Step 1: Change the tests first.**
  - `OPTIONAL_PLUGINS.map((p) => p.name)` equals `["superpowers"]`, and the describe.each covers only superpowers.
  - The devcontainer command contains no `ponytail`.
- [ ] **Step 2: Run them to see them fail.** Command: `cd apps/cli && corepack pnpm vitest run src/lib/__tests__/setup_steps.test.ts`, then `node --test packages/werkmeister-core/test/devcontainer-gen.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Remove the plugin from setup and the devcontainer; update the docs.**
- [ ] **Step 4: Verify.**
  - Both test commands pass.
  - `corepack pnpm biome check . && corepack pnpm docs:check && corepack pnpm name:check` comes back clean.
- [ ] **Step 5: Commit.** Message: `feat(setup): drop the ponytail plugin from setup and devcontainers; workspaces carry the skills`.
