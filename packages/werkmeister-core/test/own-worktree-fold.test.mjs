// SW-1359: pr_lifecycle's ownWorktree (SW-717) and pr_state's notOwnWorktree (SW-1300) are one check now,
// so the ref-rewriting steps also refuse a worktree folder that is a symlink out of the workspace.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { autosquash, rebasePrs } from "../dist/pr_lifecycle.js";
import { withSandboxHome } from "./fixtures.mjs";

const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    encoding: "utf8",
    stdio: "pipe",
  }).trim();

test("autosquash and rebase refuse a worktree folder that links to another workspace's worktree", async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "own-worktree-")));
  try {
    const src = path.join(tmp, "repos", "app");
    fs.mkdirSync(src, { recursive: true });
    git(src, "init", "-q", "-b", "main");
    git(src, "commit", "-q", "--allow-empty", "-m", "base");
    // A real worktree of a repo under repos_root, in another workspace; this one links to it.
    const other = path.join(tmp, "ws", "other", "app");
    git(src, "worktree", "add", "-q", "-b", `${os.userInfo().username}/demo`, other);
    const ws = path.join(tmp, "ws", "demo");
    fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
    fs.writeFileSync(path.join(ws, ".werkmeister", "workspace.yml"), "feature: demo\n");
    fs.symlinkSync(other, path.join(ws, "app"));
    await withSandboxHome(
      async () => {
        for (const r of [await autosquash(ws, "app"), await rebasePrs(ws, "app")]) {
          assert.equal(r.ok, false, r.lines.join("\n"));
          assert.match(r.lines[0], /^app: refused: not one of this workspace's worktrees/);
        }
      },
      {
        config: `paths:\n  repos_root: ${path.join(tmp, "repos")}\n  workspaces_root: ${path.join(tmp, "ws")}\n`,
      },
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
