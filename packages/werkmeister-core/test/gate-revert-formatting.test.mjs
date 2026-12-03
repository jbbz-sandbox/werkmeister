// SW-1355: in a grouped PR, a later commit (a fixup's formatting) reformats another ticket's lines, so
// that ticket's commit no longer reverts alone. The gate's revert row says the conflict is formatting
// only and names the two-fixup fix.

import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { revertAloneCheck } from "../dist/pr_lifecycle.js";

const git = (dir, ...args) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
const DEPS = {
  run: (cmd, args) =>
    new Promise((resolve) =>
      execFile(cmd, args, (err, stdout, stderr) =>
        resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout, stderr }),
      ),
    ),
};

/** A repo on `me/demo` with origin/main holding `f.ts`, and two ticket commits on the branch. */
function repo() {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "revert-format-")));
  const dir = path.join(tmp, "app");
  git(tmp, "init", "-q", "--bare", "-b", "main", "origin.git");
  git(tmp, "init", "-q", "-b", "main", "app");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "t");
  git(dir, "remote", "add", "origin", path.join(tmp, "origin.git"));
  const write = (name, text) => fs.writeFileSync(path.join(dir, name), text);
  write("f.ts", "const a = 1;\nconst b = 2;\nconst c = 3;\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "base");
  git(dir, "push", "-q", "origin", "main");
  git(dir, "fetch", "-q", "origin");
  git(dir, "checkout", "-q", "-b", "me/demo");
  // SW-1's fixup, committed unformatted.
  write("f.ts", "const a = 1;\nconst b  =  {x:1,\n  y:2};\nconst c = 3;\n");
  git(dir, "commit", "-qam", "SW-1 first");
  const first = git(dir, "rev-parse", "HEAD");
  // SW-2's own change is elsewhere, but formatting its files reformatted SW-1's lines with it.
  write("g.ts", "export const g = 1;\n");
  write("f.ts", "const a = 1;\nconst b = { x: 1, y: 2 };\nconst c = 3;\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "SW-2 second");
  return { tmp, dir, first };
}

test("revert row: a conflict that is formatting only says so and names the two-fixup fix (SW-1355)", async () => {
  const { tmp, dir, first } = repo();
  try {
    const head = git(dir, "rev-parse", "HEAD");
    const [ok, detail] = await revertAloneCheck(dir, "main", DEPS);
    assert.equal(ok, false);
    assert.match(detail, new RegExp(`^${first.slice(0, 7)} SW-1 first does not revert alone`));
    assert.match(detail, /formatting only/);
    assert.match(detail, /two fixups/);
    assert.equal(git(dir, "rev-parse", "HEAD"), head, "HEAD untouched");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("revert row: a conflict in content is not called formatting (SW-1355)", async () => {
  const { tmp, dir } = repo();
  try {
    fs.writeFileSync(
      path.join(dir, "f.ts"),
      "const a = 1;\nconst b = { x: 9, y: 2 };\nconst c = 3;\n",
    );
    git(dir, "commit", "-qam", "SW-2 changes the value");
    const [ok, detail] = await revertAloneCheck(dir, "main", DEPS);
    assert.equal(ok, false);
    assert.doesNotMatch(detail, /formatting only/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
