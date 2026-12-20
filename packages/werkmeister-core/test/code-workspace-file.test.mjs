// The multi-root .code-workspace file makes editors show every repo's changes,
// even though the root repo git-ignores code/.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { editorTarget, writeCodeWorkspace, writeWorkspaceGitignore } from "../dist/worktrees.js";

function mkws(newLayout) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "cws-"));
  if (newLayout) fs.mkdirSync(path.join(ws, "code"));
  return ws;
}
const read = (ws) =>
  JSON.parse(fs.readFileSync(path.join(ws, `${path.basename(ws)}.code-workspace`), "utf8"));

test("lists the root then each repo under code/", () => {
  const ws = mkws(true);
  try {
    writeCodeWorkspace(ws, ["api", "web"]);
    assert.deepEqual(read(ws).folders, [
      { name: "workspace", path: "." },
      { name: "api", path: "code/api" },
      { name: "web", path: "code/web" },
    ]);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("old layout uses root-level paths", () => {
  const ws = mkws(false);
  try {
    writeCodeWorkspace(ws, ["api"]);
    assert.deepEqual(read(ws).folders[1], { name: "api", path: "api" });
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("rewrite drops a removed repo", () => {
  const ws = mkws(true);
  try {
    writeCodeWorkspace(ws, ["api", "web"]);
    writeCodeWorkspace(ws, ["api"]);
    assert.equal(read(ws).folders.length, 2);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("the file is not git-ignored", () => {
  const ws = mkws(true);
  try {
    execFileSync("git", ["init", "-q", ws]);
    writeWorkspaceGitignore(ws, ["api"]);
    writeCodeWorkspace(ws, ["api"]);
    const r = spawnSync("git", ["check-ignore", `${path.basename(ws)}.code-workspace`], {
      cwd: ws,
    });
    assert.equal(r.status, 1);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("editorTarget: the .code-workspace file when present, else the folder", () => {
  const ws = mkws(true);
  try {
    assert.equal(editorTarget(ws), ws);
    writeCodeWorkspace(ws, ["api"]);
    assert.equal(editorTarget(ws), path.join(ws, `${path.basename(ws)}.code-workspace`));
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});
