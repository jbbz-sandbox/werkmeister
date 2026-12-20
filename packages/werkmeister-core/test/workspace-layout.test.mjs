import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { repoDir, repoDirs, repoRel } from "../dist/workspace_layout.js";
import { listRepoWorktrees } from "../dist/worktrees.js";

function mkws(...repos) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "wslayout-"));
  for (const r of repos) fs.mkdirSync(path.join(ws, r, ".git"), { recursive: true });
  return ws;
}

test("old layout: repoDir and repoRel use the root", () => {
  const ws = mkws("api");
  assert.equal(repoDir(ws, "api"), path.join(ws, "api"));
  assert.equal(repoRel(ws, "api"), "api");
});

test("new layout: repoDir and repoRel use code/", () => {
  const ws = mkws("code/api");
  assert.equal(repoDir(ws, "api"), path.join(ws, "code", "api"));
  assert.equal(repoRel(ws, "api"), "code/api");
});

test("new layout: repoDirs scans code/ only", () => {
  const ws = mkws("code/api", "code/web", "old");
  assert.deepEqual(repoDirs(ws), [path.join(ws, "code", "api"), path.join(ws, "code", "web")]);
});

test("old layout: repoDirs skips dot dirs and code-less roots", () => {
  const ws = mkws(".claude", "api");
  assert.deepEqual(repoDirs(ws), [path.join(ws, "api")]);
});

test("repoDirs of a missing workspace is []", () => {
  assert.deepEqual(repoDirs(path.join(os.tmpdir(), "wslayout-missing-xyz")), []);
});

test("listRepoWorktrees matches repoDirs in the new layout", async () => {
  const ws = mkws("code/api", "code/web");
  assert.deepEqual(
    await listRepoWorktrees(ws),
    repoDirs(ws).map((dir) => ({ repo: path.basename(dir), dir })),
  );
});

test("old workspace whose repo is named code keeps the old layout", () => {
  const ws = mkws("code", "api");
  assert.equal(repoDir(ws, "code"), path.join(ws, "code"));
  assert.equal(repoRel(ws, "api"), "api");
  assert.deepEqual(repoDirs(ws), [path.join(ws, "api"), path.join(ws, "code")]);
});

test("a file named code is not the new layout", () => {
  const ws = mkws("api");
  fs.writeFileSync(path.join(ws, "code"), "");
  assert.equal(repoDir(ws, "api"), path.join(ws, "api"));
  assert.deepEqual(repoDirs(ws), [path.join(ws, "api")]);
});
