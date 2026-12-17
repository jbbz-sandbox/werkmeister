// SW-1459: an unfolded fixup!/squash! commit stops the gate before any test row, naming
// `werkmeister pr autosquash`; the revert-alone row names it too instead of "rebuild the commits".

import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { gateTests, revertAloneCheck } from "../dist/pr_lifecycle.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

const git = (dir, ...args) =>
  execFileSync("git", ["-C", dir, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], {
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

/** `pr gate --tests` on the gate fixture after an empty commit with *subject* on the branch. */
const gateWith = (subject) =>
  withFixtureWorkspace(
    async (fx) => {
      git(fx.repo, "commit", "-q", "--allow-empty", "-m", subject);
      await withReporter(collectingReporter(), () =>
        initWorkspace({}, fx.workspace, { build: false }),
      );
      const { ok, lines } = await gateTests(fx.workspace);
      // A gate that stops before any docker call leaves no log.
      const log = fs.existsSync(fx.dockerLog) ? fs.readFileSync(fx.dockerLog, "utf8") : "";
      const execs = log.split("\n").filter((c) => c.startsWith("exec "));
      return { ok, out: lines.join("\n"), execs };
    },
    { gate: true },
  );

for (const kind of ["fixup", "squash"]) {
  test(`a ${kind}! commit stops the gate before any test row, naming pr autosquash (SW-1459)`, async () => {
    const { ok, out, execs } = await gateWith(`${kind}! change packages/lib/index.js`);
    assert.equal(ok, false, out);
    assert.match(out, /✗ fixups: .*unfolded fixup commit.*werkmeister pr autosquash/, out);
    assert.deepEqual(execs, [], out);
  });
}

test("a subject with fixup! mid-line is no fold: the tests run (SW-1459)", async () => {
  const { out, execs } = await gateWith("docs: explain fixup! commits");
  assert.doesNotMatch(out, /✗ fixups/, out);
  assert.ok(execs.length > 0, out);
});

test("--revert-only: a commit that conflicts only with its fixup names pr autosquash (SW-1459)", async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fixup-revert-")));
  const dir = path.join(tmp, "app");
  try {
    git(tmp, "init", "-q", "--bare", "-b", "main", "origin.git");
    git(tmp, "init", "-q", "-b", "main", "app");
    git(dir, "remote", "add", "origin", path.join(tmp, "origin.git"));
    fs.writeFileSync(path.join(dir, "f"), "a\nb\nc\n");
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "base");
    git(dir, "push", "-q", "origin", "main");
    git(dir, "fetch", "-q", "origin");
    git(dir, "checkout", "-q", "-b", "me/demo");
    fs.writeFileSync(path.join(dir, "f"), "a\nSW-1\nc\n");
    git(dir, "commit", "-qam", "SW-1 first change");
    fs.writeFileSync(path.join(dir, "f"), "a\nSW-1 fixed\nc\n");
    git(dir, "commit", "-qam", "fixup! SW-1 first change");
    const [ok, detail] = await revertAloneCheck(dir, "main", DEPS);
    assert.equal(ok, false);
    assert.match(detail, /unfolded fixup commits: run `werkmeister pr autosquash`/, detail);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
