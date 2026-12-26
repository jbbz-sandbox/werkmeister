// SW-1560: claude-probe reads Claude's permission_denials, yet init wrote it into Codex, Cursor and OpenCode workspaces
// too, and their stage files told the agent to check permission rules with it.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { workspaceAllowRules } from "../dist/harness/claude/hooks_gen.js";
import { HARNESS_IDS } from "../dist/harness/types.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { writeClaudeProbe } from "../dist/temp_home.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

// A model of its own: the fixture's config names none for codex.
const init = (fx, harness) =>
  withReporter(collectingReporter(), () =>
    initWorkspace(harness ? { harness, model: "o-test" } : {}, fx.workspace, { build: false }),
  );

const helpers = (root) => fs.readdirSync(path.join(root, ".werkmeister", "bin")).sort();

/** The workspace's own files (no `.git`, no code repo) whose text includes *needle*. */
const naming = (root, needle) =>
  fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(root, path.join(e.parentPath, e.name)))
    .filter((f) => !/^(\.git|app|code)\//.test(f))
    .filter((f) => fs.readFileSync(path.join(root, f), "utf8").includes(needle));

for (const harness of HARNESS_IDS.filter((h) => h !== "claude"))
  test(`init on ${harness}: no claude-probe, a stale copy goes, and no generated file names it (SW-1560)`, async () => {
    for (const workspace of [
      { context_strategy: "icm", work_type: "feature" },
      { context_strategy: "icm", work_type: "bugfix" },
      { context_strategy: "icm", work_type: "refactor" },
      { context_strategy: "jit", work_type: "feature" },
    ])
      await withFixtureWorkspace(
        async (fx) => {
          writeClaudeProbe(fx.workspace);
          await init(fx, harness);
          const label = `${harness} ${JSON.stringify(workspace)}`;
          assert.deepEqual(
            helpers(fx.workspace),
            ["with-fixture-workspace", "with-temp-home"],
            label,
          );
          assert.deepEqual(naming(fx.workspace, "claude-probe"), [], label);
          const neutral = naming(fx.workspace, "No permission probe exists for this harness");
          assert.ok(neutral.includes(".werkmeister/werkmeister-context.md"), label);
          if (workspace.context_strategy === "icm")
            assert.ok(
              neutral.some((f) => f.startsWith("stages/")),
              label,
            );
        },
        { workspace },
      );
  });

test("init on claude still writes all three helpers and names the probe (SW-1560)", async () => {
  await withFixtureWorkspace(
    async (fx) => {
      await init(fx);
      assert.deepEqual(helpers(fx.workspace), [
        "claude-probe",
        "with-fixture-workspace",
        "with-temp-home",
      ]);
      const files = naming(fx.workspace, "`.werkmeister/bin/claude-probe`");
      assert.ok(files.includes("stages/03_exercise/CONTEXT.md"), files.join(", "));
      assert.ok(files.includes(".werkmeister/werkmeister-context.md"), files.join(", "));
    },
    { workspace: { context_strategy: "icm", work_type: "bugfix" } },
  );
});

test("a workspace with no werkmeister worktree gets no with-fixture-workspace allow rule (SW-1560)", async () => {
  await withFixtureWorkspace(async (fx) => {
    await init(fx);
    const rules = workspaceAllowRules(fx.workspace);
    assert.ok(rules.length > 0);
    assert.deepEqual(
      rules.filter((r) => r.includes("with-fixture-workspace")),
      [],
    );
  });
});

test("init after a switch to codex commits the probe's removal on the record branch (SW-1560)", async () => {
  await withFixtureWorkspace(async (fx) => {
    const git = (...args) => execFileSync("git", args, { cwd: fx.workspace, encoding: "utf8" });
    await init(fx);
    git("add", "-A");
    git("commit", "-qm", "run", "--allow-empty");
    assert.match(git("ls-files", ".werkmeister/bin"), /claude-probe/);
    await init(fx, "codex");
    assert.doesNotMatch(git("ls-files", ".werkmeister/bin"), /claude-probe/);
    assert.equal(git("status", "--porcelain", ".werkmeister/bin"), "");
  });
});
