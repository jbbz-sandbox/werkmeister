// SW-1300: a PR file's `worktree:` was joined to the workspace unchecked, so pr status, the gate
// and close-out (git fetch, push origin --delete) could run in another workspace's clone.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { readPrFiles } from "../dist/pr_state.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";

function workspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pr-bounds-"));
  const ws = path.join(root, "ws");
  fs.mkdirSync(path.join(ws, "stages", "04_propose", "output"), { recursive: true });
  fs.mkdirSync(path.join(ws, "app"));
  fs.writeFileSync(path.join(ws, "app", ".git"), "gitdir: /x/.git/worktrees/app\n");
  fs.mkdirSync(path.join(ws, "notes"));
  fs.mkdirSync(path.join(root, "other", "app"), { recursive: true });
  fs.writeFileSync(path.join(root, "other", "app", ".git"), "gitdir: /y/.git/worktrees/app\n");
  fs.symlinkSync(path.join(root, "other", "app"), path.join(ws, "out"));
  return { root, ws };
}
const prFile = (ws, worktree) =>
  fs.writeFileSync(
    path.join(ws, "stages", "04_propose", "output", "pr-app.md"),
    `---\nstatus: merged\nbranch: them/x\n${worktree === undefined ? "" : `worktree: ${worktree}\n`}---\n# t\n`,
  );

test("worktree: must name a direct child of the workspace that holds a .git", async () => {
  const { root, ws } = workspace();
  try {
    prFile(ws, undefined);
    assert.equal(readPrFiles(ws)[0].dir, "app");
    prFile(ws, "app");
    assert.equal(readPrFiles(ws)[0].dir, "app");
    for (const bad of [
      "../other/app",
      path.join(root, "other", "app"),
      "app/../app",
      "out",
      "notes",
      "missing",
    ]) {
      prFile(ws, bad);
      // Left out with a warning, so nothing runs in it and the workspace's other PRs carry on.
      const reporter = collectingReporter();
      assert.deepEqual(await withReporter(reporter, async () => readPrFiles(ws)), [], bad);
      assert.match(
        reporter.text(),
        /worktree: .* is not one of this workspace's worktrees.*skipped/,
        bad,
      );
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
