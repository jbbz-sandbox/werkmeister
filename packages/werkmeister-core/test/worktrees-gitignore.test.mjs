// `.env.<svc>` holds one service's resolved secrets (issue #100), so the
// workspace root's managed .gitignore must keep it out of the tracked repo.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { writeWorkspaceGitignore } from "../dist/worktrees.js";

test("per-service secret env files are git-ignored at the workspace root", () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "wsgi-"));
  try {
    execFileSync("git", ["init", "-q", ws]);
    writeWorkspaceGitignore(ws, ["sandbox"]);
    const ignored = execFileSync("git", ["check-ignore", ".env", ".env.backend", ".env.auth-web"], {
      cwd: ws,
      encoding: "utf8",
    })
      .trim()
      .split("\n");
    assert.deepEqual(ignored, [".env", ".env.backend", ".env.auth-web"]);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

function gitignoreSection(ws) {
  return fs.readFileSync(path.join(ws, ".gitignore"), "utf8").split("\n");
}

test("new layout ignores code/ with one rule", () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "wsgi-"));
  try {
    execFileSync("git", ["init", "-q", ws]);
    fs.mkdirSync(path.join(ws, "code", "api"), { recursive: true });
    fs.writeFileSync(path.join(ws, "code", "api", "f.txt"), "x");
    writeWorkspaceGitignore(ws, ["api", "web"]);
    const lines = gitignoreSection(ws);
    assert.ok(lines.includes("/code/"));
    assert.ok(!lines.some((l) => l === "/api/" || l === "/web/"));
    const status = execFileSync("git", ["status", "--porcelain", "-uall"], {
      cwd: ws,
      encoding: "utf8",
    });
    assert.ok(!status.split("\n").some((l) => l.slice(3).startsWith("code/")), status);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("old layout keeps one rule per repo", () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "wsgi-"));
  try {
    execFileSync("git", ["init", "-q", ws]);
    writeWorkspaceGitignore(ws, ["api", "web"]);
    const lines = gitignoreSection(ws);
    assert.ok(lines.includes("/api/") && lines.includes("/web/"));
    assert.ok(!lines.includes("/code/"));
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});
