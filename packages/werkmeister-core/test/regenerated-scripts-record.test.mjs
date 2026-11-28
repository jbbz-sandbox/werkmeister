// SW-1244: `machine migrate` and an init rerun rewrote the tracked .werkmeister/bin scripts and
// committed nothing, so a run's `git commit -a` swept them into its own stage commit.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { migrate } from "../dist/migrate.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { tempHomeWrapper } from "../dist/temp_home.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const quiet = (fn) => withReporter(collectingReporter(), fn);
// migrate stops before the workspace steps on a machine with no repo fragment to sync.
const FRAGMENT = `services:\n  lib:\n    type: cli\n    path: packages/lib\n    test: "true"\nrepo:\n  path_mappings:\n    packages/lib: lib\n`;

/** Init the fixture workspace, commit it, then leave with-temp-home as an older CLI wrote it. */
async function staleScripts(fx) {
  await quiet(() => initWorkspace({}, fx.workspace, { build: false }));
  git(fx.workspace, "add", "-A");
  git(fx.workspace, "commit", "-qm", "init");
  const wrapper = tempHomeWrapper(fx.workspace);
  assert.ok(wrapper.startsWith(fx.root + path.sep), "the fixture's, not ~/features'");
  fs.appendFileSync(wrapper, "# an older generator's text\n");
  git(fx.workspace, "commit", "-qam", "older scripts");
  return wrapper;
}

test("machine migrate commits the workspace scripts it regenerates", async () => {
  await withFixtureWorkspace(
    async (fx) => {
      const wrapper = await staleScripts(fx);
      const steps = await migrate({ running: async () => [], prWatch: { platform: "linux" } });
      assert.ok(
        steps.every((s) => s.ok),
        JSON.stringify(steps, null, 2),
      );
      assert.doesNotMatch(fs.readFileSync(wrapper, "utf8"), /older generator/);
      assert.equal(git(fx.workspace, "status", "--porcelain"), "");
      assert.equal(
        git(fx.workspace, "log", "-1", "--format=%s"),
        "chore: regenerate workspace scripts",
      );
    },
    { fragment: FRAGMENT },
  );
});

test("an init rerun commits the workspace scripts with the contracts", async () => {
  await withFixtureWorkspace(async (fx) => {
    const wrapper = await staleScripts(fx);
    await quiet(() => initWorkspace({}, fx.workspace, { build: false }));
    assert.doesNotMatch(fs.readFileSync(wrapper, "utf8"), /older generator/);
    assert.equal(git(fx.workspace, "status", "--porcelain", "--", ".werkmeister/bin"), "");
    assert.match(
      git(fx.workspace, "log", "-1", "--name-only", "--format=%s"),
      /^chore: regenerate workspace contracts\n[\s\S]*\.werkmeister\/bin\/with-temp-home/,
    );
  });
});
