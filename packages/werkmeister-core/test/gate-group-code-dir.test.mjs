// SW-1574: the gate's group row ran git in <ws>/<worktree>, so with the worktree under code/ every
// `git log` failed and the row passed with a warning instead of checking the commits.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

import { dotDir } from "../dist/config.js";
import { clean, DIFF_API, deps, failed, gate, icmWorkspace } from "./gate-helpers.mjs";

const exec = promisify(execFile);

/** The group row for real *commits* ([subject, changes a file]) in the worktree of either layout. */
async function groupRow(codeDir, commits) {
  const ws = icmWorkspace({ codeDir });
  fs.appendFileSync(path.join(dotDir(ws), "workspace.yml"), "group:\n  - SW-2\n  - SW-3\n");
  const wt = path.join(ws, codeDir ? "code" : "", "app");
  const git = (...args) =>
    exec("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-C", wt, ...args]);
  try {
    await git("init", "-q");
    await git("commit", "-q", "--allow-empty", "-m", "base");
    await git("update-ref", "refs/remotes/origin/main", "HEAD");
    for (const [i, [subject, changes]] of commits.entries()) {
      if (changes) fs.writeFileSync(path.join(wt, `f${i}`), "x\n");
      await git("add", "-A");
      await git("commit", "-q", "--allow-empty", "-m", subject);
    }
    const d = deps([DIFF_API]);
    // Real git for the reads the group row makes, so a wrong folder fails as it does in a workspace.
    const run = async (bin, args, ...rest) => {
      if (bin !== "git" || args[2] !== "log") return d.run(bin, args, ...rest);
      try {
        return { code: 0, ...(await exec(bin, args)) };
      } catch (e) {
        return { code: e.code, stdout: e.stdout, stderr: e.stderr };
      }
    };
    const g = await gate(ws, { ...d, run });
    assert.deepEqual(failed(g), []);
    return g.checks.find((c) => c.name === "group").detail;
  } finally {
    clean(ws);
  }
}

for (const codeDir of [true, false]) {
  const layout = codeDir ? "code/<worktree>" : "<worktree> in the workspace";

  test(`gate: one non-empty commit per ticket passes with no warning, ${layout} (SW-1574)`, async () => {
    assert.equal(
      await groupRow(codeDir, [
        ["o/app#7 lead", true],
        ["SW-2 member", true],
        ["SW-3 member", true],
      ]),
      "every group: member has a commit: SW-2, SW-3",
    );
  });

  test(`gate: a group: member with no commit is reported, ${layout} (SW-1574)`, async () => {
    const detail = await groupRow(codeDir, [
      ["o/app#7 lead", true],
      ["SW-2 member", true],
    ]);
    assert.match(detail, /^warning: SW-3 has no commit in origin\/main\.\.HEAD/);
    assert.doesNotMatch(detail, /SW-2 has no commit/);
  });

  test(`gate: a group: member whose commit is empty is reported, ${layout} (SW-1574)`, async () => {
    const detail = await groupRow(codeDir, [
      ["o/app#7 lead", true],
      ["SW-2 member", true],
      ["SW-3 nothing", false],
    ]);
    assert.match(detail, /^warning: empty commit "SW-3 nothing" \(app\)/);
    assert.doesNotMatch(detail, /"SW-2 member"/);
  });
}
