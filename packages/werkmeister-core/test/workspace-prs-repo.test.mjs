// SW-1031: a GitHub event names a repo, so only the workspaces with a worktree of it are read.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { getWorkspacePRs } from "../dist/sandbox.js";

test("a failed gh call on a GitHub repo is unread, not a branch without a PR", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "prs-unread-"));
  const bin = path.join(root, "gh.sh");
  const gh = (script) => fs.writeFileSync(bin, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  const env = { WERKMEISTER_GH_BIN: bin, WERKMEISTER_WORKSPACES_ROOT: root };
  const before = Object.keys(env).map((k) => [k, process.env[k]]);
  Object.assign(process.env, env);
  t.after(() => {
    for (const [k, v] of before)
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    fs.rmSync(root, { recursive: true, force: true });
  });
  for (const [name, origin] of [
    ["app", "git@github-work:acme/app.git"], // an SSH alias, as two accounts on one machine need
    ["elsewhere", "git@gitlab.com:acme/elsewhere.git"],
  ]) {
    const dir = path.join(root, "ws", name);
    fs.mkdirSync(dir, { recursive: true });
    const git = (...args) => execFileSync("git", ["-C", dir, ...args]);
    git("init", "-q", "-b", "work");
    git("remote", "add", "origin", origin);
    const who = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
    git(...who, "commit", "-q", "--allow-empty", "-m", "x");
  }
  const unread = async () =>
    (await getWorkspacePRs())[0].repos.map((r) => [r.repo, r.state, r.unread]);

  // gh 2.102.0's own words for a repo that isn't on GitHub: that one just has no PR.
  const NOT_GITHUB =
    "none of the git remotes configured for this repository point to a known GitHub host.";
  gh(`case $PWD in */elsewhere) echo '${NOT_GITHUB}' ;; *) echo 'HTTP 403: rate limit' ;; esac >&2
exit 1`);
  assert.deepEqual(await unread(), [
    ["app", null, true],
    ["elsewhere", null, undefined],
  ]);
  gh("echo '[]'");
  assert.deepEqual(await unread(), [
    ["app", null, undefined],
    ["elsewhere", null, undefined],
  ]);
});

test("getWorkspacePRs({ repo }) reads only the workspaces with a worktree of that repo", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "prs-repo-"));
  const before = process.env.WERKMEISTER_WORKSPACES_ROOT;
  process.env.WERKMEISTER_WORKSPACES_ROOT = root;
  t.after(() => {
    if (before === undefined) delete process.env.WERKMEISTER_WORKSPACES_ROOT;
    else process.env.WERKMEISTER_WORKSPACES_ROOT = before;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const repo = (ws, name, origin) => {
    const dir = path.join(root, ws, name);
    fs.mkdirSync(dir, { recursive: true });
    execFileSync("git", ["init", "-q", dir]);
    if (origin) execFileSync("git", ["-C", dir, "remote", "add", "origin", origin]);
  };
  repo("app-only", "app", "git@github.com:Acme/App.git");
  repo("both", "app", "https://github.com/acme/app.git");
  repo("both", "lib", "git@github.com:acme/lib.git");
  repo("lib-only", "lib", "git@github.com:acme/lib.git");
  repo("no-origin", "app");
  fs.mkdirSync(path.join(root, "empty"));
  fs.writeFileSync(path.join(root, "README.md"), "");

  const read = async (opts) =>
    (await getWorkspacePRs(opts)).map((w) => [w.name, w.repos.map((r) => r.repo)]);
  assert.deepEqual(await read({ repo: "acme/app" }), [
    ["app-only", ["app"]],
    // Its other PRs too: the card shows the workspace whole.
    ["both", ["app", "lib"]],
  ]);
  assert.deepEqual(await read({ repo: "acme/other" }), []);
  assert.deepEqual(
    (await read()).map(([name]) => name),
    ["app-only", "both", "empty", "lib-only", "no-origin"],
  );
});
