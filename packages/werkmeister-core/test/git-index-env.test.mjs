// SW-1549: git exports GIT_INDEX_FILE to some hooks, and it beats `git -C <dir>`: a werkmeister
// `git add` made under one must stage in <dir>'s index, never in the caller's.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { run, runAsync } from "../dist/proc.js";
import { runCapture } from "../dist/tool_bins.js";

const clean = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")),
);
const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, env: clean, encoding: "utf8", stdio: "pipe" });

test("GIT_INDEX_FILE at a decoy: git add stages in the -C repo's index", async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "git-index-env-")));
  const saved = process.env.GIT_INDEX_FILE;
  try {
    const [target, decoy] = ["target", "decoy"].map((name) => {
      const dir = path.join(tmp, name);
      fs.mkdirSync(dir);
      git(dir, "init", "-q");
      return dir;
    });
    for (const f of ["a", "b", "c"]) fs.writeFileSync(path.join(target, f), `${f}\n`);
    process.env.GIT_INDEX_FILE = path.join(decoy, ".git", "index");

    // Each spawn helper in turn: run (sync), runAsync, and runCapture (childEnv).
    run(["git", "-C", target, "add", "a"], { capture: true, check: true });
    await runAsync(["git", "-C", target, "add", "b"], { capture: true, check: true });
    assert.equal((await runCapture("git", ["-C", target, "add", "c"])).code, 0);

    assert.equal(git(decoy, "ls-files"), "", "decoy index untouched");
    assert.equal(git(target, "ls-files"), "a\nb\nc\n");
  } finally {
    if (saved === undefined) delete process.env.GIT_INDEX_FILE;
    else process.env.GIT_INDEX_FILE = saved;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
