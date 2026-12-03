// SW-1062: `pr push` with no conflict_head pushes a rewrite of the PR's own branch (a CI fix folded by
// `pr autosquash`, a `pr rebase`) when it only modifies the PR's commits, with a lease on the PR head
// it reads itself. A rewrite that drops or adds a commit, or a head this branch never held, is refused.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { autosquash, openPrs, pushPrs, readPrFiles, writePrFields } from "../dist/pr_lifecycle.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** An open PR of two ticket commits on the fixture's bare origin; returns the helpers the cases use. */
async function openGrouped(fx) {
  await withReporter(collectingReporter(), () => initWorkspace({}, fx.workspace, { build: false }));
  const branch = git(fx.repo, "branch", "--show-current");
  const remote = path.join(fx.root, "remotes/o/app.git");
  const commit = (file, msg) => {
    fs.writeFileSync(path.join(fx.repo, file), `${msg}\n`);
    git(fx.repo, "add", file);
    git(fx.repo, "commit", "-qm", msg);
    return git(fx.repo, "rev-parse", "HEAD");
  };
  commit("one.txt", "SW-1 first");
  commit("two.txt", "SW-2 second");
  const open = await openPrs(fx.workspace, undefined, undefined, { wait: false });
  assert.equal(open.ok, true, open.lines.join("\n"));
  const origin = () => git(remote, "rev-parse", branch);
  assert.equal(origin(), git(fx.repo, "rev-parse", "HEAD"), "pr open pushed the branch");
  assert.equal(readPrFiles(fx.workspace)[0].fm.conflict_head, undefined, "no conflict flagged");
  return { branch, remote, commit, origin };
}

test("pr push takes a CI fix folded by pr autosquash on the pushed branch, leasing on the PR head it reads (SW-1062)", async () => {
  await withFixtureWorkspace(
    async (fx) => {
      const { commit, origin } = await openGrouped(fx);
      const before = origin();
      commit("one.txt", "fixup! SW-1 first");
      const fold = await autosquash(fx.workspace);
      assert.equal(fold.ok, true, fold.lines.join("\n"));
      const push = await pushPrs(fx.workspace);
      assert.equal(push.ok, true, push.lines.join("\n"));
      assert.match(push.lines[0], new RegExp(`pushed .*lease ${before.slice(0, 12)}`));
      assert.equal(origin(), git(fx.repo, "rev-parse", "HEAD"));
    },
    { gate: true, worktrees: true },
  );
});

test("pr push takes a branch pr rebase moved onto a newer base (SW-1062)", async () => {
  await withFixtureWorkspace(
    async (fx) => {
      const { remote, origin } = await openGrouped(fx);
      // main moves on origin; the branch is rebased onto it, as `pr rebase` does.
      const other = path.join(fx.root, "other");
      git(fx.root, "clone", "-q", "--branch", "main", remote, other);
      fs.writeFileSync(path.join(other, "base.txt"), "moved\n");
      git(other, "add", "base.txt");
      git(other, "-c", "user.name=o", "-c", "user.email=o@x", "commit", "-qm", "main moved");
      git(other, "push", "-q", "origin", "main");
      git(fx.repo, "fetch", "-q", "origin", "main");
      git(fx.repo, "rebase", "-q", "origin/main");
      const push = await pushPrs(fx.workspace);
      assert.equal(push.ok, true, push.lines.join("\n"));
      assert.equal(origin(), git(fx.repo, "rev-parse", "HEAD"));
    },
    { gate: true, worktrees: true },
  );
});

test("pr push still refuses a rewrite that drops or adds a commit, or a PR head this branch never held (SW-1062)", async () => {
  await withFixtureWorkspace(
    async (fx) => {
      const { branch, remote, commit, origin } = await openGrouped(fx);
      const pushed = origin();
      const refused = async (label, why) => {
        const r = await pushPrs(fx.workspace);
        assert.equal(r.ok, false, `${label}: ${r.lines.join("\n")}`);
        assert.match(r.lines[0], why, label);
        assert.equal(origin(), pushed, `${label}: origin untouched`);
      };

      // Dropped: SW-2's commit is gone and SW-1's rewritten.
      git(fx.repo, "reset", "-q", "--hard", "HEAD~1");
      git(fx.repo, "commit", "-q", "--amend", "-m", "SW-1 first, reworded");
      await refused("dropped", /drops or adds/);

      // Added: SW-1 rewritten and a new commit on top.
      git(fx.repo, "reset", "-q", "--hard", pushed);
      git(fx.repo, "commit", "-q", "--amend", "-m", "SW-2 second, reworded");
      commit("three.txt", "SW-3 third");
      await refused("added", /drops or adds/);

      // A reviewer force-pushed a head this branch never held: never overwritten.
      git(fx.repo, "reset", "-q", "--hard", pushed);
      const reviewer = path.join(fx.root, "reviewer");
      git(fx.root, "clone", "-q", "--branch", branch, remote, reviewer);
      git(
        reviewer,
        "-c",
        "user.name=r",
        "-c",
        "user.email=r@x",
        "commit",
        "-q",
        "--amend",
        "-m",
        "SW-2 by the reviewer",
      );
      git(reviewer, "push", "-q", "--force", "origin", branch);
      const theirs = git(remote, "rev-parse", branch);
      git(fx.repo, "commit", "-q", "--amend", "-m", "SW-2 second, mine");
      const r = await pushPrs(fx.workspace);
      assert.equal(r.ok, false, r.lines.join("\n"));
      assert.match(r.lines[0], /never held/);
      assert.equal(origin(), theirs, "the reviewer's head stays");
    },
    { gate: true, worktrees: true },
  );
});

// Review of SW-1062: a conflict fix pushed earlier left conflict_head; then the agent pushed a new
// commit with plain `git push`. A later CI fix still goes through: origin's head is one this branch held.
test("pr push takes a CI fix after an old conflict_head that a plain git push moved past (SW-1062)", async () => {
  await withFixtureWorkspace(
    async (fx) => {
      const { branch, commit, origin } = await openGrouped(fx);
      writePrFields(readPrFiles(fx.workspace)[0], { conflict_head: origin() });
      commit("three.txt", "SW-2 more");
      git(fx.repo, "push", "-q", "origin", branch);
      commit("one.txt", "fixup! SW-1 first");
      assert.equal((await autosquash(fx.workspace)).ok, true);
      const push = await pushPrs(fx.workspace);
      assert.equal(push.ok, true, push.lines.join("\n"));
      assert.equal(origin(), git(fx.repo, "rev-parse", "HEAD"));
    },
    { gate: true, worktrees: true },
  );
});
