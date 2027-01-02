// Split from fixture-workspace.test.mjs so the slow end-to-end runs share the cores: gate rows, merge and issue flows.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { servicesYamlPath } from "../dist/config.js";
import { closeOut, gatePrs, gateTests, openPrs, refreshPrStatus } from "../dist/pr_lifecycle.js";
import { syncRegistry } from "../dist/registry_sync.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

test("with execRuns the gate's lint and test rows pass or fail on the registry's commands (SW-473)", async () => {
  const gate = (lint, libTest) =>
    withFixtureWorkspace(
      async (fx) => {
        await withReporter(collectingReporter(), () =>
          initWorkspace({}, fx.workspace, { build: false }),
        );
        return gatePrs(fx.workspace);
      },
      {
        gate: true,
        execRuns: true,
        services: `services:\n  lib: { type: cli, repo: app, path: packages/lib, test: "${libTest}" }\nrepos:\n  app: { services: [lib], lint: "${lint}", path_mappings: { packages/lib: lib } }\n`,
      },
    );
  const pass = await gate("true", "test -f packages/lib/index.js");
  assert.equal(pass.ok, true, pass.lines.join("\n"));
  const badLint = await gate("false", "true");
  assert.equal(badLint.ok, false);
  assert.match(badLint.lines.join("\n"), /✗ lint: false → exit 1/);
  const badTest = await gate("true", "false");
  assert.equal(badTest.ok, false);
  assert.match(badTest.lines.join("\n"), /✗ test lib: false → exit 1/);
});

test("a grouped icm gate fixture passes pr gate with no hand edits (SW-464)", async () => {
  await withFixtureWorkspace(
    async (fx) => {
      assert.match(
        fs.readFileSync(path.join(fx.workspace, ".werkmeister", "workspace.yml"), "utf8"),
        /group:\n\s+- SW-2/,
      );
      await withReporter(collectingReporter(), () =>
        initWorkspace({}, fx.workspace, { build: false }),
      );
      const { ok, lines } = await gatePrs(fx.workspace);
      const out = lines.join("\n");
      assert.equal(ok, true, out);
      assert.match(out, /✓ merge:/);
      assert.match(out, /✓ exercise: stages\/04_propose\/output\/exercise\.md/);
    },
    { gate: true, workspace: { group: ["SW-2"], context_strategy: "icm" } },
  );
});

test("with merged the fake gh reports the PR merged, so a run reaches workspace close (SW-482)", async () => {
  await withFixtureWorkspace(
    async (fx) => {
      await withReporter(collectingReporter(), () =>
        initWorkspace({}, fx.workspace, { build: false }),
      );
      const open = await openPrs(fx.workspace);
      assert.equal(open.ok, true, open.lines.join("\n"));
      const status = await refreshPrStatus(fx.workspace);
      assert.match(status.lines.join("\n"), /app: shipped https:\/\/github\.com\/o\/app\/pull\/1/);
      // SW-959: without ghFiles the fake gh's PR touches no fragment, as before.
      assert.doesNotMatch(status.lines.join("\n"), /registry sync/);
      await withReporter(collectingReporter(), () =>
        closeOut("demo", { skipPostmortem: "fixture" }),
      );
      assert.equal(fs.existsSync(fx.workspace), false, "the workspace is removed");
      assert.match(fs.readFileSync(fx.dockerLog, "utf8"), /^compose .* down /m);
    },
    { gate: true, merged: true, worktrees: true },
  );
});

test("with ghFiles naming the fragment, pr status on the merged PR flags the registry sync (SW-959)", async () => {
  await withFixtureWorkspace(
    async (fx) => {
      await withReporter(collectingReporter(), () =>
        initWorkspace({}, fx.workspace, { build: false }),
      );
      assert.equal((await openPrs(fx.workspace)).ok, true);
      const out = (await refreshPrStatus(fx.workspace)).lines.join("\n");
      assert.match(
        out,
        /^registry sync needed: app fragment changed in https:\/\/github\.com\/o\/app\/pull\/1$/m,
      );
      assert.match(out, /app: shipped/);
    },
    { gate: true, merged: true, ghFiles: [".werkmeister/services.yaml"] },
  );
});

// SW-959: sync_on_merge auto with the source checkout on main reaches the real sync; its write stays in the fixture.
test("with ghFiles and sync_on_merge auto, pr status syncs the registry under the fixture, not the caller's HOME", async () => {
  const fragment =
    'services:\n  lib:\n    type: cli\n    path: packages/lib\n    test: "true"\nrepo:\n  sync_on_merge: auto\n  path_mappings:\n    packages/lib: lib\n';
  await withFixtureWorkspace(
    async (fx) => {
      // Before any write: the registry and HOME the sync uses are inside the fixture, never the caller's.
      const target = servicesYamlPath();
      assert.ok(target.startsWith(fx.root + path.sep), target);
      assert.ok(fx.env.HOME.startsWith(fx.root + path.sep), fx.env.HOME);
      // The fixture's registry is hand-written; the sync on merge only rewrites a generated one.
      assert.equal(
        syncRegistry().every((s) => s.ok),
        true,
      );
      await withReporter(collectingReporter(), () =>
        initWorkspace({}, fx.workspace, { build: false }),
      );
      assert.equal((await openPrs(fx.workspace)).ok, true);
      // The source clone waits on fixture-source (SW-234); the sync pulls only on the PR's base.
      const source = path.join(fx.root, "repos", "app");
      execFileSync("git", ["-C", source, "switch", "-q", "main"]);
      execFileSync("git", ["-C", source, "branch", "-q", "-u", "origin/main"]);
      // A trailing comment the rewrite drops, so the test sees the write land at target.
      fs.appendFileSync(target, "# before the sync on merge\n");
      const out = (await refreshPrStatus(fx.workspace)).lines.join("\n");
      assert.match(out, /^registry synced for app \(https:\/\/github\.com\/o\/app\/pull\/1\)/m);
      assert.doesNotMatch(fs.readFileSync(target, "utf8"), /# before the sync on merge/);
    },
    {
      gate: true,
      merged: true,
      worktrees: true,
      fragment,
      ghFiles: [".werkmeister/services.yaml"],
    },
  );
});

// SW-509: o/<repo>#N refs resolve to the fixture's GitHub project, so the fake gh logs every move.
test("with issue, pr open, pr status and workspace close move it through the fake gh (SW-509)", async () => {
  await withFixtureWorkspace(
    async (fx) => {
      await withReporter(collectingReporter(), () =>
        initWorkspace({}, fx.workspace, { build: false }),
      );
      const open = await openPrs(fx.workspace, undefined, undefined, { wait: false });
      assert.equal(open.ok, true, open.lines.join("\n"));
      await refreshPrStatus(fx.workspace);
      const closed = collectingReporter();
      await withReporter(closed, () => closeOut("demo", { skipPostmortem: "fixture" }));
      const gh = fs.readFileSync(fx.ghLog, "utf8");
      assert.match(gh, /^issue edit 1 -R o\/app --add-label status: in review$/m);
      assert.match(gh, /^issue close 1 -R o\/app --reason completed$/m);
      assert.match(gh, /^issue comment 1 -R o\/app --body /m);
      assert.doesNotMatch(closed.text(), /no Jira REST credentials/);
    },
    { gate: true, merged: true, worktrees: true, issue: "o/app#1" },
  );
});

// SW-1197: a failed `gh pr create` keeps the recorded pass, so the retry runs no test row and goes straight to the create.
test("with createFails a pr open retry after pr gate --tests runs no test exec and creates again", async () => {
  await withFixtureWorkspace(
    async (fx) => {
      await withReporter(collectingReporter(), () =>
        initWorkspace({}, fx.workspace, { build: false }),
      );
      const execs = () =>
        fs
          .readFileSync(fx.dockerLog, "utf8")
          .split("\n")
          .filter((c) => c.startsWith("exec "));
      const gated = await gateTests(fx.workspace);
      assert.equal(gated.ok, true, gated.lines.join("\n"));
      const tested = execs().length;
      assert.ok(tested > 0, "pr gate --tests ran its rows");
      for (const n of [1, 2]) {
        const open = await openPrs(fx.workspace);
        const out = open.lines.join("\n");
        assert.equal(open.ok, false, out);
        assert.match(
          out,
          /✓ tests: reused the passing gate from .* \(pr gate --tests\)/,
          `open ${n}`,
        );
        assert.match(out, /✓ clean: clean/);
        assert.match(out, /gh pr create failed — fake gh: pr create failed \(fixture\)/);
      }
      assert.equal(execs().length, tested, "neither pr open ran a row");
      const creates = fs.readFileSync(fx.ghLog, "utf8").match(/^pr create /gm) ?? [];
      assert.equal(creates.length, 2);
    },
    { gate: true, createFails: true },
  );
});
