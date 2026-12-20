// A session anywhere inside a workspace resolves to its root, in either layout.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { detectWorkspaceFromCwd } from "../dist/config.js";
import { findWorkspaceRoot } from "../dist/workspace_init.js";
import { scrapeIssueId } from "../dist/workspace_prompts.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

async function fromEach(codeDir, relDirs, check) {
  await withFixtureWorkspace(
    async (fx) => {
      const ws = fs.realpathSync(fx.workspace);
      const prev = process.cwd();
      try {
        for (const rel of relDirs(codeDir)) {
          const dir = path.join(ws, rel);
          fs.mkdirSync(dir, { recursive: true });
          process.chdir(dir);
          check(ws, rel);
        }
      } finally {
        process.chdir(prev);
      }
    },
    { repos: [{ name: "app" }], codeDir, worktrees: true },
  );
}

test("code-dir workspace resolves to its root from root, code/ and code/<repo>/src", async () => {
  await fromEach(
    true,
    () => ["", "code", "code/app", "code/app/src"],
    (ws, rel) => {
      assert.equal(fs.realpathSync(detectWorkspaceFromCwd()), ws, rel);
      assert.equal(fs.realpathSync(findWorkspaceRoot()), ws, rel);
    },
  );
});

test("old-layout workspace resolves unchanged", async () => {
  await fromEach(
    false,
    () => ["", "app", "app/src"],
    (ws, rel) => {
      assert.equal(fs.realpathSync(detectWorkspaceFromCwd()), ws, rel);
      assert.equal(fs.realpathSync(findWorkspaceRoot()), ws, rel);
    },
  );
});

test("scrapeIssueId reads the branch of a repo under code/", async () => {
  await withFixtureWorkspace(
    async (fx) => {
      execFileSync("git", [
        "-C",
        path.join(fx.workspace, "code", "app"),
        "checkout",
        "-q",
        "-b",
        "jay/SW-123-thing",
      ]);
      assert.equal(scrapeIssueId(fx.workspace), "SW-123");
    },
    { repos: [{ name: "app" }], codeDir: true, worktrees: true, jira: true },
  );
});
