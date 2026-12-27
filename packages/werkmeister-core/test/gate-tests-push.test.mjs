// SW-1310: `pr gate --tests` also dry-runs the push, so missing access shows in the implement stage and not
// first at `pr open`. Real git against the fixture's bare origin; only gh and docker are fakes.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { gatePrs, gateTests } from "../dist/pr_lifecycle.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

const git = (dir, ...args) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: "pipe" }).trim();

/** *fn* in the `--gate` fixture, inited; *opts* as withFixtureWorkspace takes them. */
const inFixture = (fn, opts = {}) =>
  withFixtureWorkspace(
    async (fx) => {
      await withReporter(collectingReporter(), () =>
        initWorkspace({}, fx.workspace, { build: false }),
      );
      await fn(fx);
    },
    { gate: true, ...opts },
  );

const rowsOf = (g, name) => g.lines.filter((l) => new RegExp(`[✓✗] ${name}\\b`).test(l));

test("pr gate --tests dry-runs the push of the checked-out branch, with no PR file (SW-1310)", async () => {
  await inFixture(
    async (fx) => {
      const g = await gateTests(fx.workspace);
      assert.equal(g.ok, true, g.lines.join("\n"));
      assert.deepEqual(
        rowsOf(g, "push").map((l) => l.trim()),
        ["✓ push: can push me/demo to origin"],
      );
      assert.equal(git(fx.repo, "ls-remote", "origin", "me/demo"), "", "a dry run pushes nothing");
    },
    { prFile: false },
  );
});

test("no push access fails pr gate --tests with pr gate's own message, and keeps the test pass (SW-1310)", async () => {
  await inFixture(async (fx) => {
    git(fx.repo, "remote", "set-url", "--push", "origin", path.join(fx.root, "no-such-repo.git"));
    const tests = await gateTests(fx.workspace);
    const out = tests.lines.join("\n");
    assert.equal(tests.ok, false, out);
    const [row] = rowsOf(tests, "push");
    assert.match(row, /✗ push: .*no-such-repo\.git/);
    assert.match(out, /load a key \(`ssh-add`\) or fix origin's credentials/);
    assert.equal(rowsOf(tests, "test lib").length, 1, out);
    assert.match(rowsOf(tests, "test lib")[0], /✓/);
    const pass = path.join(fx.workspace, ".werkmeister", "logs", "gate-pass-app.json");
    assert.ok(fs.existsSync(pass), "the tests passed, so `pr open` can reuse them");

    const full = await gatePrs(fx.workspace);
    assert.deepEqual(rowsOf(full, "push"), [row]);
  });
});

test("a rewritten branch that was pushed before is no access failure under --tests (SW-1310)", async () => {
  await inFixture(async (fx) => {
    git(fx.repo, "push", "-q", "origin", "me/demo");
    const id = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
    git(fx.repo, ...id, "commit", "-q", "--amend", "-m", "rewritten");
    const g = await gateTests(fx.workspace);
    assert.equal(g.ok, true, g.lines.join("\n"));
    assert.match(rowsOf(g, "push")[0], /✓ push: can push me\/demo to origin \(rewritten since/);
  });
});

test("a PR file's `branch:` that reads as a git option pushes nothing (SW-1310)", async () => {
  await inFixture(async (fx) => {
    git(fx.repo, "config", "push.default", "current");
    const file = path.join(fx.workspace, ".werkmeister", "notes", "pr-app.md");
    const text = fs.readFileSync(file, "utf8");
    fs.writeFileSync(file, text.replace("branch: me/demo", 'branch: "--no-dry-run"'));
    const g = await gateTests(fx.workspace);
    assert.match(rowsOf(g, "push")[0], /✗ push: .*--no-dry-run/, g.lines.join("\n"));
    assert.equal(git(fx.repo, "ls-remote", "origin", "me/demo"), "", "nothing was pushed");
  });
});

test("a worktree with no changes gets no push row (SW-1310)", async () => {
  await inFixture(
    async (fx) => {
      git(fx.repo, "reset", "-q", "--hard", "origin/main");
      const g = await gateTests(fx.workspace);
      assert.deepEqual(rowsOf(g, "push"), [], g.lines.join("\n"));
    },
    { prFile: false },
  );
});
