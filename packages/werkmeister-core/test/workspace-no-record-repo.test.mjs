// SW-1309: with no sandbox-workspace clone, create made a plain folder with only a warning, pr open
// called it a detached HEAD, and close-out deleted the run's stage outputs with the folder.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { collectingReporter, withReporter } from "../dist/reporter.js";
import { commitAndPush } from "../dist/sandbox.js";
import { provisionWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

test("a record commit in a folder with no git repo says so, not 'detached HEAD'", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "no-record-"));
  try {
    const r = await commitAndPush(dir, "chore: record");
    assert.equal(r.ok, false);
    assert.match(r.message, /no git repository/);
    assert.doesNotMatch(r.message, /detached HEAD/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("create refuses when the workspace repo has no clone, naming the fix, and makes no folder", async () => {
  await withFixtureWorkspace(
    async (fx) => {
      const reporter = collectingReporter();
      await assert.rejects(
        withReporter(reporter, () =>
          provisionWorkspace({ feature: "norecord", repos: "app" }, { build: false }),
        ),
        /No workspace repo clone at \S+\/repos\/ws:[\s\S]*werkmeister machine setup/,
      );
      assert.ok(!fs.existsSync(path.join(path.dirname(fx.workspace), "norecord")));
    },
    { workspaceRepo: false },
  );
});

test("close-out keeps a workspace folder with no record branch in the handoff dir before deleting it", async () => {
  const { removeWorkspace } = await import("../dist/sandbox.js");
  const { execFileSync } = await import("node:child_process");
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "no-record-close-")));
  const ws = path.join(tmp, "ws", "plain");
  fs.mkdirSync(path.join(ws, "stages", "01_research", "output"), { recursive: true });
  fs.writeFileSync(path.join(ws, "stages", "01_research", "output", "decisions.md"), "kept\n");
  try {
    await withSandboxHome(
      async (home) => {
        const r = await withReporter(collectingReporter(), () =>
          removeWorkspace("plain", { closedOut: true }),
        );
        const tgz = path.join(home, "handoff", "plain", "plain-record.tgz");
        assert.match(
          r.output,
          /plain: no record branch \(not a git repository\); kept the folder in/,
        );
        assert.ok(!fs.existsSync(ws), "the folder is removed after it is kept");
        const files = execFileSync("tar", ["-tzf", tgz], { encoding: "utf8" });
        assert.match(files, /stages\/01_research\/output\/decisions\.md/);
      },
      {
        config: `paths:\n  workspaces_root: ${path.join(tmp, "ws")}\n  repos_root: ${path.join(tmp, "repos")}\n`,
      },
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("the gate fails a workspace folder with no .git on a record row", async () => {
  const { clean, DIFF_API, deps, failed, gate, icmWorkspace } = await import("./gate-helpers.mjs");
  const ws = icmWorkspace();
  fs.rmSync(path.join(ws, ".git"), { recursive: true });
  try {
    const g = await gate(ws, deps([DIFF_API]));
    assert.ok(failed(g).includes("record"), failed(g).join(","));
    assert.match(g.checks.find((c) => c.name === "record").detail, /is not a git repository/);
  } finally {
    clean(ws);
  }
});
