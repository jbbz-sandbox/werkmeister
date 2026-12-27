// SW-1586: `pr autosquash` and `pr open` rebased in the person's own worktree, so an edit made there before a stop
// was reset away by `git rebase --abort`.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { autosquash, defaultDeps, openPrs } from "../dist/pr_lifecycle.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const commit = (fx, file, text, msg) => {
  fs.writeFileSync(path.join(fx.repo, file), `${text}\n`);
  git(fx.repo, "add", file);
  git(fx.repo, "commit", "-qm", msg);
};

/** Run *command* with an edit made in the worktree as its rebase returns, before anything else runs. */
async function whileEditing(fx, command) {
  const head = git(fx.repo, "rev-parse", "HEAD");
  const real = defaultDeps();
  let rebases = 0;
  const run = async (bin, args, cwd) => {
    const r = await real.run(bin, args, cwd);
    if (bin === "git" && args.includes("rebase") && !args.includes("--abort")) {
      rebases++;
      fs.writeFileSync(path.join(fx.repo, "note.txt"), "mine\n");
    }
    return r;
  };
  const r = await command({ ...real, run, sleep: async () => {} });
  const gate = path.join(fx.workspace, ".werkmeister", ".gate");
  return {
    ok: r.ok,
    out: r.lines.join("\n"),
    rebases,
    moved: git(fx.repo, "rev-parse", "HEAD") !== head,
    note: fs.readFileSync(path.join(fx.repo, "note.txt"), "utf8"),
    status: git(fx.repo, "status", "--porcelain"),
    copies: fs.existsSync(gate) ? fs.readdirSync(gate).filter((f) => f.startsWith("rebase-")) : [],
  };
}

function assertEditKept(r) {
  assert.equal(r.rebases, 1, r.out);
  assert.equal(r.note, "mine\n", `the edit was erased:\n${r.out}`);
  assert.equal(r.status, "M note.txt");
  assert.equal(r.ok, false, r.out);
  assert.equal(r.moved, false, "the branch is as it was");
  assert.deepEqual(r.copies, []);
}

const fold = (conflict) =>
  withFixtureWorkspace(
    async (fx) => {
      commit(fx, "note.txt", "later", "SW-0 note");
      commit(fx, "a.txt", "1", "SW-1 first");
      // In a.txt too, SW-2 stops the fixup from applying next to SW-1.
      commit(fx, conflict ? "a.txt" : "b.txt", "2", "SW-2 second");
      commit(fx, "a.txt", "1, fixed", "fixup! SW-1 first");
      return whileEditing(fx, (deps) => autosquash(fx.workspace, undefined, deps));
    },
    { worktrees: true },
  );

test("pr autosquash: an edit made as the fold stops on a conflict is not erased", async () => {
  const r = await fold(true);
  assertEditKept(r);
  assert.match(r.out, /failed: the rebase stopped and was aborted, so the branch is as it was/);
});

test("pr autosquash: an edit made while a clean fold runs stops it before the branch moves", async () => {
  const r = await fold(false);
  assertEditKept(r);
  assert.match(r.out, /failed: the worktree changed while the rebase ran/);
});

const openBehind = (change) =>
  withFixtureWorkspace(
    async (fx) => {
      await withReporter(collectingReporter(), () =>
        initWorkspace({}, fx.workspace, { build: false }),
      );
      // Under the fixture's own commit: the rebase stops there, and by then git must track the note.
      const change = git(fx.repo, "rev-parse", "HEAD");
      git(fx.repo, "reset", "-q", "--hard", "HEAD~1");
      commit(fx, "note.txt", "later", "SW-0 note");
      git(fx.repo, "cherry-pick", change);
      return whileEditing(fx, (deps) => openPrs(fx.workspace, undefined, deps));
    },
    { gate: true, behind: true, change },
  );

test("pr open: an edit made as its rebase stops on a conflict is not erased", async () => {
  const r = await openBehind("x.txt");
  assertEditKept(r);
  assert.match(r.out, /✗ base: .+ conflicts in x\.txt — aborted, branch unchanged/);
});

test("pr open: an edit made while a clean rebase runs stops it before the branch moves", async () => {
  const r = await openBehind(undefined);
  assertEditKept(r);
  assert.match(r.out, /✗ base: .+ failed: the worktree changed while the rebase ran/);
});
