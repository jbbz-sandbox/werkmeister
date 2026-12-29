// SW-1651: `pr push`, autosquash and the rebase run git on the host in the worktrees notOwnWorktree accepts, so what a
// workspace writes (a `.git` file, a PR file) must not lead git to a config or an option of its choice.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { aheadOfPr } from "../dist/pr_lifecycle.js";
import { notOwnWorktree, originBase } from "../dist/pr_state.js";
import { withSandboxHome } from "./fixtures.mjs";

test("a .git file counts only when git itself ends up in a repo under the repos root", async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "own-gitdir-")));
  try {
    const ws = path.join(tmp, "ws", "demo");
    const real = path.join(tmp, "repos", "app", ".git", "worktrees", "x");
    const own = path.join(ws, "a", "repos", "app", ".git", "worktrees", "x");
    const deep = path.join(ws, "a", "b", "c", "d");
    for (const d of [real, own, deep, path.join(ws, "app")]) fs.mkdirSync(d, { recursive: true });
    // As text, `link/../../..` is tmp, the repos root's parent; git follows the link first and lands in ws/a.
    fs.symlinkSync(deep, path.join(ws, "link"));
    const viaLink = `${ws}/link/../../../repos/app/.git/worktrees/x`;
    assert.equal(path.resolve(viaLink), real);
    assert.equal(fs.realpathSync.native(viaLink), own);
    const check = (text) => {
      fs.writeFileSync(path.join(ws, "app", ".git"), text);
      return notOwnWorktree(ws, "app", true);
    };
    await withSandboxHome(
      () => {
        assert.equal(check(`gitdir: ${real}\n`), null, "a real worktree");
        assert.ok(check(`gitdir: ${viaLink}\n`), "through a symlink");
        assert.ok(check(`gitdir: ${own}\ngitdir: ${real}\n`), "git reads the first line too");
        assert.ok(check(`x\ngitdir: ${real}\n`), "not at the start");
        assert.ok(check(`gitdir: ${real}-gone\n`), "no such folder");
        assert.equal(
          check(`gitdir: ${path.relative(path.join(ws, "app"), real)}\n`),
          null,
          "relative",
        );
        // Node reads the byte 0xff as U+FFFD, so the two would follow different links.
        fs.symlinkSync(real, path.join(ws, "k\uFFFD"));
        assert.ok(
          check(Buffer.concat([Buffer.from(`gitdir: ${ws}/k`), Buffer.from([0xff, 0x0a])])),
          "not UTF-8",
        );
      },
      { config: `paths:\n  repos_root: ${path.join(tmp, "repos")}\n` },
    );
    // By default repos and workspaces share a root, so the workspace is where a source repo would be.
    const self = path.join(ws, ".git", "worktrees", "x");
    fs.mkdirSync(self, { recursive: true });
    await withSandboxHome(
      () => assert.match(check(`gitdir: ${self}\n`) ?? "accepted", /a repo that holds it/),
      { config: `paths:\n  repos_root: ${path.dirname(ws)}\n` },
    );
    fs.symlinkSync(path.join(tmp, "repos"), path.join(tmp, "repos-link"));
    await withSandboxHome(
      () => assert.equal(check(`gitdir: ${real}\n`), null, "a symlinked repos root"),
      { config: `paths:\n  repos_root: ${path.join(tmp, "repos-link")}\n` },
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("originBase never returns a branch name git would read as an option", async () => {
  const run = async () => ({ code: 0, stdout: "--no-such-option\n", stderr: "" });
  assert.equal(await originBase("/w", run), "origin/main");
});

test("aheadOfPr never passes git a head_sha that isn't a commit name", async () => {
  const calls = [];
  const run = async (_bin, args) => {
    calls.push(args.join(" "));
    return { code: 0, stdout: args.includes("symbolic-ref") ? "me/x\n" : "2\n", stderr: "" };
  };
  const f = { fm: { branch: "me/x", base: "main" } };
  assert.equal(await aheadOfPr("/w", f, "abc123", { run }), 2);
  calls.length = 0;
  assert.equal(await aheadOfPr("/w", f, "--no-such-option", { run }), 0);
  assert.deepEqual(calls, []);
});
