// SW-1282: `workspace new` fetched each code repo three times (create's preflight, init's reconcile
// preflight, createWorktree), each with no timeout. One bounded fetch per repo per create.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { collectingReporter, withReporter } from "../dist/reporter.js";
import { provisionWorkspace } from "../dist/workspace_init.js";
import { repoSourceProblem } from "../dist/worktrees.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

test("a create fetches each repo once", async () => {
  await withFixtureWorkspace(async (fx) => {
    const trace = path.join(fx.env.HOME, "git-trace.log");
    const prev = process.env.GIT_TRACE;
    process.env.GIT_TRACE = trace;
    const reporter = collectingReporter();
    try {
      await withReporter(reporter, () =>
        provisionWorkspace({ feature: "onefetch", repos: "app" }, { build: false }),
      ).catch((e) => assert.fail(`${e.message}\n${reporter.text()}`));
    } finally {
      if (prev === undefined) delete process.env.GIT_TRACE;
      else process.env.GIT_TRACE = prev;
    }
    const fetches = fs
      .readFileSync(trace, "utf8")
      .split("\n")
      .filter((l) => /trace: built-in: git fetch\b/.test(l));
    // One per repo the create fetches: app, and the sandbox-workspace clone when the fixture has one.
    const repos = 1 + Number(fs.existsSync(path.join(fx.root, "repos", "sandbox-workspace")));
    assert.equal(fetches.length, repos, fetches.join("\n"));
    // The clones are shared: no fetch prunes the refs other workspaces read.
    for (const f of fetches) assert.doesNotMatch(f, /--prune/, f);
  });
});

test("a remote that never answers fails the repo check within the timeout, naming the repo", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "stuck-remote-"));
  try {
    const src = path.join(tmp, "app");
    const git = (...a) => execFileSync("git", ["-C", src, ...a], { stdio: "ignore" });
    execFileSync("git", ["init", "-q", "-b", "main", src]);
    // An ext:: transport whose helper answers nothing for 30 s: a stand-in for a hung remote.
    git("config", "protocol.ext.allow", "always");
    git("remote", "add", "origin", "ext::sh -c sleep% 30");
    const start = Date.now();
    const problem = repoSourceProblem(src, { timeout: 3 });
    assert.ok(Date.now() - start < 20_000, `took ${Date.now() - start} ms`);
    assert.match(problem ?? "", /^app: `git fetch origin` timed out after 3 s/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
