// SW-1515: edits made straight in the standards checkout reached every workspace with no review; the check said nothing.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { checkStandards } from "../dist/standards.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const MODULE =
  "---\ndomain: demo\nsummary: a well-formed module\napplies_to:\n  - '**/*.ts'\n---\n\n# Demo\n";
const ID = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
};
const git = (dir, ...args) =>
  execFileSync("git", ["-C", dir, ...args], { stdio: "pipe", env: { ...process.env, ...ID } });

/** The warnings of `check(dir)` after *change(dir)* on a clean clone of a standards repo. */
async function warningsAfter(change, check = () => checkStandards()) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "std-checkout-")));
  const dir = path.join(root, "standards");
  try {
    fs.mkdirSync(dir);
    git(root, "init", "-q", "--bare", "-b", "main", "origin.git");
    git(dir, "init", "-q", "-b", "main");
    fs.writeFileSync(path.join(dir, "demo.md"), MODULE);
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "base");
    git(dir, "remote", "add", "origin", path.join(root, "origin.git"));
    git(dir, "push", "-q", "-u", "origin", "main");
    change(dir);
    const result = await withSandboxHome(async () => check(dir), {
      config: `overrides:\n  standards_dir: ${dir}\n`,
    });
    assert.deepEqual(result.errors, []);
    assert.equal(result.moduleCount, 1);
    return result.warnings.map((w) => w.replace(dir, "<dir>"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const dirty = (dir) => fs.appendFileSync(path.join(dir, "demo.md"), "more\n");
const commit = (dir) => {
  dirty(dir);
  git(dir, "commit", "-qam", "local");
};
const DIRTY = "<dir> has uncommitted changes: 1 file(s). Changes to the standards go by PR";
const AHEAD =
  "<dir> has 1 local commit(s) that are not on origin. Changes to the standards go by PR";

test("a clean checkout gives no warning", async () => {
  assert.deepEqual(await warningsAfter(() => {}), []);
});

test("an uncommitted change warns", async () => {
  assert.deepEqual(await warningsAfter(dirty), [DIRTY]);
});

test("a local commit warns, and both warn together", async () => {
  assert.deepEqual(await warningsAfter(commit), [AHEAD]);
  const both = (dir) => {
    commit(dir);
    dirty(dir);
  };
  assert.deepEqual(await warningsAfter(both), [DIRTY, AHEAD]);
});

test("no warning where git has no answer: not a checkout, nothing tracked, no origin", async () => {
  const noGit = (dir) => fs.rmSync(path.join(dir, ".git"), { recursive: true });
  assert.deepEqual(await warningsAfter(noGit), []);
  const untracked = (dir) => {
    noGit(dir);
    git(path.dirname(dir), "init", "-q");
  };
  assert.deepEqual(await warningsAfter(untracked), []);
  const noOrigin = (dir) => {
    commit(dir);
    git(dir, "remote", "remove", "origin");
  };
  assert.deepEqual(await warningsAfter(noOrigin), []);
});

test("another tree given is not checked for its checkout's state", async () => {
  assert.deepEqual(await warningsAfter(dirty, (dir) => checkStandards(dir)), []);
});
