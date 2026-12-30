// SW-1689: the revert row passed a commit that did not build by itself, and its text claimed more than the check did.

import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { revertAloneCheck } from "../dist/pr_lifecycle.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { strategyById } from "../dist/strategies/index.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const git = (dir, ...args) =>
  execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    encoding: "utf8",
    stdio: "pipe",
  }).trim();
const DEPS = {
  run: (cmd, args) =>
    new Promise((resolve) =>
      execFile(cmd, args, (err, stdout, stderr) =>
        resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout, stderr }),
      ),
    ),
};

test("the revert row says it checked for conflicts and built nothing (SW-1689)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "revert-row-"));
  try {
    git(dir, "init", "-q", "-b", "main");
    git(dir, "commit", "-q", "--allow-empty", "-m", "base");
    git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
    // The second commit uses what the first adds: each reverts with no conflict, and reverting the first breaks the build.
    for (const [file, text] of [
      ["a.js", "export const a = 1;\n"],
      ["b.js", 'import { a } from "./a.js";\n'],
    ]) {
      fs.writeFileSync(path.join(dir, file), text);
      git(dir, "add", file);
      git(dir, "commit", "-qm", file);
    }
    assert.deepEqual(await revertAloneCheck(dir, "main", DEPS), [
      true,
      "each of 2 commits reverts with no conflict (not built)",
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a grouped run's contract forbids --unidiff-zero and builds each commit after a split (SW-1689)", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "revert-row-icm-"));
  const std = fs.mkdtempSync(path.join(os.tmpdir(), "revert-row-standards-"));
  try {
    for (const [work_type, stage] of [
      ["feature", "03_implement"],
      ["bugfix", "02_fix"],
    ]) {
      const workspaceRoot = path.join(root, work_type);
      fs.mkdirSync(workspaceRoot);
      await withSandboxHome(
        () =>
          withReporter(collectingReporter(), async () =>
            strategyById("icm").init({
              workspaceRoot,
              workspaceName: "demo",
              repos: [["repo", "me/demo"]],
              task: "t",
              meta: { FEATURE: "demo", SERVICES: "api" },
              inputs: { work_type, starting_prompt: "p", autonomous: "false", group: "SW-2" },
              configOverride: null,
            }),
          ),
        { config: `overrides:\n  standards_dir: ${std}\n` },
      );
      const text = fs.readFileSync(path.join(workspaceRoot, "stages", stage, "CONTEXT.md"), "utf8");
      const split = /Never split a mixed diff afterwards by hunk[^.]*\.(?: [^.]*\.){0,2}/.exec(
        text,
      );
      assert.match(split?.[0] ?? "", /`--unidiff-zero`/, stage);
      assert.match(split?.[0] ?? "", /build each commit alone/, stage);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(std, { recursive: true, force: true });
  }
});
