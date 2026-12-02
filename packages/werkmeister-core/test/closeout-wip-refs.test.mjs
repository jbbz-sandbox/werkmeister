// SW-1383: removing a workspace deletes its refs/werkmeister/wip/<workspace>/ snapshots (SW-1350) in each
// source clone, so git gc can reclaim them; another workspace's, one whose name starts with this one's included, stay.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as path from "node:path";
import { test } from "node:test";

import { closeOut, openPrs, refreshPrStatus } from "../dist/pr_lifecycle.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const WIP = [
  "demo/20261201T000000000Z",
  "demo/20261202T000000000Z",
  "demo-2/20261202T000000000Z",
  "other/20261202T000000000Z",
];
const wipRefs = (src) =>
  git(src, "for-each-ref", "--format=%(refname)", "refs/werkmeister/wip/")
    .split("\n")
    .filter(Boolean);

/** Seeds the snapshots, runs *close*, and checks only demo's are gone. */
async function check(fx, close) {
  await withReporter(collectingReporter(), () => initWorkspace({}, fx.workspace, { build: false }));
  const source = path.join(fx.root, "repos", path.basename(fx.repo));
  const head = git(source, "rev-parse", "HEAD");
  for (const w of WIP) git(source, "update-ref", `refs/werkmeister/wip/${w}`, head);
  const result = await close();
  // Each deleted ref is printed with its SHA, the only way back to a snapshot once its ref is gone.
  for (const w of WIP.slice(0, 2))
    assert.match(JSON.stringify(result), new RegExp(`refs/werkmeister/wip/${w} ${head}`));
  assert.deepEqual(git(source, "for-each-ref", "refs/werkmeister/wip/demo/"), "");
  assert.deepEqual(wipRefs(source), [
    "refs/werkmeister/wip/demo-2/20261202T000000000Z",
    "refs/werkmeister/wip/other/20261202T000000000Z",
  ]);
}

test("abandon deletes the workspace's wip snapshot refs and no other workspace's", async () => {
  await withFixtureWorkspace(
    (fx) =>
      check(fx, () =>
        withReporter(collectingReporter(), () => closeOut("demo", { abandon: "fixture probe" })),
      ),
    { worktrees: true, postmortem: true, jira: true, workspace: { issue_id: "SW-2" } },
  );
});

test("a merged close-out deletes the workspace's wip snapshot refs and no other workspace's", async () => {
  await withFixtureWorkspace(
    (fx) =>
      check(fx, async () => {
        const open = await openPrs(fx.workspace);
        assert.equal(open.ok, true, open.lines.join("\n"));
        await refreshPrStatus(fx.workspace);
        return withReporter(collectingReporter(), () =>
          closeOut("demo", { skipPostmortem: "fixture" }),
        );
      }),
    { gate: true, merged: true, worktrees: true },
  );
});
