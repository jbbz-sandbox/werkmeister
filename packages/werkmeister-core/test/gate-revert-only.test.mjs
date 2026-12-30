// SW-1337: `pr gate --revert-only` runs the revert-alone row alone, with git only, so a grouped run
// checks each ticket's commit when it is made, not after the full test run.

import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { gateRevertOnly } from "../dist/pr_lifecycle.js";

const git = (dir, ...args) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
/** Real `run`, recording each command line, to prove nothing but git runs. */
function spyDeps() {
  const ran = [];
  return {
    ran,
    run: (cmd, args) => {
      ran.push([cmd, ...args]);
      return new Promise((resolve) =>
        execFile(cmd, args, (err, stdout, stderr) =>
          resolve({
            code: err ? (typeof err.code === "number" ? err.code : 1) : 0,
            stdout,
            stderr,
          }),
        ),
      );
    },
  };
}

/**
 * A workspace folder holding one code worktree `app` on `me/demo`, its origin's main holding `f`.
 * Like a real workspace, `app` is a linked worktree of a host checkout (`.host`, a dot folder, so
 * not a code worktree itself), whose shared `.git/worktrees` every workspace sees.
 */
function workspace({ group = "SW-2" } = {}) {
  const ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "revert-only-")));
  fs.mkdirSync(path.join(ws, ".werkmeister"));
  fs.writeFileSync(path.join(ws, ".werkmeister", "workspace.yml"), `group: "${group}"\n`);
  const host = path.join(ws, ".host");
  const dir = path.join(ws, "app");
  git(ws, "init", "-q", "--bare", "-b", "main", "origin.git");
  git(ws, "init", "-q", "-b", "main", ".host");
  git(host, "config", "user.email", "t@example.com");
  git(host, "config", "user.name", "t");
  git(host, "remote", "add", "origin", path.join(ws, "origin.git"));
  fs.writeFileSync(path.join(host, "f"), "a\nb\nc\nd\ne\nf\ng\n");
  git(host, "add", ".");
  git(host, "commit", "-qm", "base");
  git(host, "push", "-q", "origin", "main");
  git(host, "fetch", "-q", "origin");
  git(host, "worktree", "add", "-q", "-b", "me/demo", dir);
  return { ws, host, dir };
}

function commit(dir, subject, line) {
  const p = path.join(dir, "f");
  const lines = fs.readFileSync(p, "utf8").split("\n");
  lines[line - 1] = subject;
  fs.writeFileSync(p, lines.join("\n"));
  git(dir, "add", ".");
  git(dir, "commit", "-qm", subject);
  return git(dir, "rev-parse", "HEAD");
}

test("adjacent tickets: fails naming the commit, runs only git, leaves HEAD and the tree", async () => {
  const { ws, host, dir } = workspace();
  try {
    const first = commit(dir, "SW-1 first change", 2);
    commit(dir, "SW-2 second change", 3);
    const head = git(dir, "rev-parse", "HEAD");
    const worktrees = git(host, "worktree", "list", "--porcelain");
    const deps = spyDeps();
    const r = await gateRevertOnly(ws, undefined, deps);
    assert.equal(r.ok, false);
    const out = r.lines.join("\n");
    assert.match(out, /^app: gate FAILED/);
    assert.match(
      out,
      new RegExp(`✗ revert: ${first.slice(0, 7)} SW-1 first change does not revert alone`),
    );
    assert.deepEqual([...new Set(deps.ran.map((c) => c[0]))], ["git"]);
    // SW-1337 review: no copy is registered in the host checkout's shared .git/worktrees.
    assert.ok(!deps.ran.some((c) => c.includes("worktree")), "no git worktree command");
    assert.equal(git(host, "worktree", "list", "--porcelain"), worktrees);
    assert.equal(git(dir, "rev-parse", "HEAD"), head);
    assert.equal(git(dir, "status", "--porcelain"), "");
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("tickets apart: passes with the default runner, which loads no machine registry", async () => {
  const { ws, dir } = workspace();
  try {
    commit(dir, "SW-1 first change", 1);
    commit(dir, "SW-2 second change", 6);
    const r = await gateRevertOnly(ws, "app");
    assert.equal(r.ok, true);
    assert.match(r.lines.join("\n"), /✓ revert: each of 2 commits reverts with no conflict/);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("an unknown worktree name is refused", async () => {
  const { ws } = workspace();
  try {
    await assert.rejects(gateRevertOnly(ws, "nope", spyDeps()), /No code worktree named nope/);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("ungrouped workspace: nothing to check, as in the full gate", async () => {
  const { ws, dir } = workspace({ group: "" });
  try {
    commit(dir, "SW-1 first change", 2);
    commit(dir, "SW-1 second change", 3);
    const deps = spyDeps();
    assert.deepEqual(await gateRevertOnly(ws, undefined, deps), {
      ok: true,
      lines: ["not a grouped PR, nothing to check"],
    });
    assert.deepEqual(deps.ran, []);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});
