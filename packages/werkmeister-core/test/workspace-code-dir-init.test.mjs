// New workspaces keep repo worktrees under code/; old ones keep them at the root.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace, provisionWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

const init = (ws) =>
  withReporter(collectingReporter(), () => initWorkspace({}, ws, { build: false }));

/** List repo `name` in workspace.yml and drop its worktree, as if it had never been made. */
function addRepo(fx, name, rel) {
  execFileSync("git", [
    "-C",
    path.join(fx.root, "repos", name),
    "worktree",
    "remove",
    "--force",
    path.join(fx.workspace, rel),
  ]);
  const ymlPath = path.join(fx.workspace, ".werkmeister", "workspace.yml");
  fs.appendFileSync(ymlPath, `repos: app,${name}\n`);
}

const TWO = { repos: [{ name: "app" }, { name: "b" }] };

test("reconcile creates a missing repo under code/ in a code-dir workspace", async () => {
  await withFixtureWorkspace(
    async (fx) => {
      addRepo(fx, "b", "code/b");
      await init(fx.workspace);
      assert.ok(fs.existsSync(path.join(fx.workspace, "code", "b", ".git")));
      assert.ok(!fs.existsSync(path.join(fx.workspace, "b")));
    },
    { ...TWO, codeDir: true, worktrees: true },
  );
});

test("adding a repo to an old workspace lands at the root", async () => {
  await withFixtureWorkspace(
    async (fx) => {
      addRepo(fx, "b", "b");
      await init(fx.workspace);
      assert.ok(fs.existsSync(path.join(fx.workspace, "b", ".git")));
      assert.ok(!fs.existsSync(path.join(fx.workspace, "code")));
    },
    { ...TWO, worktrees: true },
  );
});

test("a brand-new workspace gets a code/ folder", async () => {
  await withFixtureWorkspace(
    async () => {
      const dir = await withReporter(collectingReporter(), () =>
        provisionWorkspace({ feature: "fresh", repos: "app" }, { build: false }),
      );
      assert.ok(fs.statSync(path.join(dir, "code")).isDirectory());
      assert.ok(fs.existsSync(path.join(dir, "code", "app", ".git")));
      assert.ok(!fs.existsSync(path.join(dir, "app")));
    },
    { slotsFull: true },
  );
});
