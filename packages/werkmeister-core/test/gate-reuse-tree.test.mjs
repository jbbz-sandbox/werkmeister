// SW-1610: a recorded gate pass is for the files it tested, not for a commit, so `pr gate --tests` on an
// uncommitted tree still counts for `pr open` once those files are committed. Real git; docker and gh are fakes.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { gateTests, openPrs } from "../dist/pr_lifecycle.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

const LIB = "packages/lib/index.js";
const REUSED = /✓ tests: reused the passing gate from \S+ \(pr gate --tests\): same files \(tree /;

const git = (dir, ...args) =>
  execFileSync(
    "git",
    ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
    { encoding: "utf8", stdio: "pipe" },
  ).trim();
const write = (fx, rel, text) => fs.writeFileSync(path.join(fx.repo, rel), text);
const commitAll = (fx) => {
  git(fx.repo, "add", "-A");
  git(fx.repo, "commit", "-q", "-m", "work");
};
const passFile = (fx) => path.join(fx.workspace, ".werkmeister", "logs", "gate-pass-app.json");
/** The gate's `docker exec` calls so far: lint, format and test rows. */
const execs = (fx) =>
  fs
    .readFileSync(fx.dockerLog, "utf8")
    .split("\n")
    .filter((c) => c.startsWith("exec ")).length;

/** One `lib` service whose test and the repo's format command are as given. */
const registry = ({ test: cmd = "true", format } = {}) =>
  `services:
  lib:
    type: cli
    repo: app
    path: packages/lib
    test: ${JSON.stringify(cmd)}
repos:
  app:
    services: [lib]
    path_mappings:
      packages/lib: lib
${format ? `    format: ${JSON.stringify(format)}\n` : ""}`;

/** *fn* in the inited `--gate` fixture. */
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

/** `pr gate --tests` on *fx*, which must pass. */
async function gated(fx) {
  const g = await gateTests(fx.workspace);
  const out = g.lines.join("\n");
  assert.equal(g.ok, true, out);
  return out;
}
/** `pr open` on *fx*: its output and how many container commands it ran. */
async function opened(fx) {
  const before = execs(fx);
  const r = await openPrs(fx.workspace, undefined, undefined, { wait: false });
  const out = r.lines.join("\n");
  assert.equal(r.ok, true, out);
  return { out, ran: execs(fx) - before };
}

test("a pass on uncommitted files, a new one included, is reused by pr open once they are committed", async () => {
  await inFixture(async (fx) => {
    write(fx, LIB, "edited\n");
    write(fx, "packages/lib/new.js", "new\n");
    await gated(fx);
    assert.ok(execs(fx) > 0, "the gate ran its test row");
    commitAll(fx);
    const { out, ran } = await opened(fx);
    assert.match(out, REUSED);
    assert.equal(ran, 0, out);
  });
});

test("pr open reruns when a committed file is not the one tested", async () => {
  await inFixture(async (fx) => {
    write(fx, LIB, "edited\n");
    await gated(fx);
    write(fx, LIB, "edited again\n");
    commitAll(fx);
    const { out, ran } = await opened(fx);
    assert.match(out, /✓ tests: rerunning — the files changed since the recorded pass/);
    assert.ok(ran > 0, out);
  });
});

test("pr open reruns when a file it tested was left out of the commit", async () => {
  await inFixture(async (fx) => {
    write(fx, "packages/lib/new.js", "new\n");
    await gated(fx);
    fs.rmSync(path.join(fx.repo, "packages/lib/new.js"));
    const { out, ran } = await opened(fx);
    assert.match(out, /rerunning — the files changed/);
    assert.ok(ran > 0, out);
  });
});

test("pr open reruns when a code change moved the base", async () => {
  await inFixture(async (fx) => {
    await gated(fx);
    const source = path.join(fx.root, "repos", "app");
    git(source, "fetch", "-q", "origin", "main");
    git(source, "switch", "-q", "--detach", "origin/main");
    fs.writeFileSync(path.join(source, "other.js"), "moved\n");
    git(source, "add", "other.js");
    git(source, "commit", "-q", "-m", "main moved");
    git(source, "push", "-q", "origin", "HEAD:main");
    const { out, ran } = await opened(fx);
    assert.match(out, /rerunning — origin\/main moved since the recorded pass/);
    assert.ok(ran > 0, out);
  });
});

test("pr open reruns when a test command changed", async () => {
  await inFixture(
    async (fx) => {
      await gated(fx);
      fs.writeFileSync(path.join(fx.root, "services.yaml"), registry({ test: "true --ci" }));
      const { out, ran } = await opened(fx);
      assert.match(out, /rerunning — test commands changed since the recorded pass/);
      assert.ok(ran > 0, out);
    },
    { services: registry() },
  );
});

test("files that change while the tests run leave no record, and the gate says so", async () => {
  await inFixture(
    async (fx) => {
      const out = await gated(fx);
      assert.equal(fs.readFileSync(path.join(fx.repo, LIB), "utf8"), "mid-run\n", "the row ran");
      assert.match(out, /the files changed while the gate ran: no pass recorded/);
      assert.equal(fs.existsSync(passFile(fx)), false);
    },
    { services: registry({ test: `echo mid-run > ${LIB}` }), execRuns: true },
  );
});

test("a format rewrite is what the pass covers: committed it is reused, discarded it reruns", async () => {
  const opts = { services: registry({ format: `echo tidy > ${LIB}; : {files}` }), execRuns: true };
  await inFixture(async (fx) => {
    assert.match(await gated(fx), /✓ format: rewrote packages\/lib\/index\.js/);
    commitAll(fx);
    assert.match((await opened(fx)).out, REUSED);
  }, opts);
  await inFixture(async (fx) => {
    await gated(fx);
    git(fx.repo, "checkout", "-q", "--", LIB);
    const r = await openPrs(fx.workspace, undefined, undefined, { wait: false });
    assert.match(r.lines.join("\n"), /rerunning — the files changed/);
  }, opts);
});

test("a record from before SW-1610, with no tree, is ignored", async () => {
  await inFixture(async (fx) => {
    await gated(fx);
    const { tree, ...old } = JSON.parse(fs.readFileSync(passFile(fx), "utf8"));
    assert.match(tree, /^[0-9a-f]{40}$/);
    const head = git(fx.repo, "rev-parse", "HEAD");
    fs.writeFileSync(passFile(fx), JSON.stringify({ ...old, head }));
    const { out, ran } = await opened(fx);
    assert.doesNotMatch(out, /reused the passing gate/);
    assert.ok(ran > 0, out);
  });
});
