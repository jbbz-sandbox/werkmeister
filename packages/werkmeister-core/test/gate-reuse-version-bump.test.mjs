// SW-1545: a release's version commit landing on the base between `pr gate --tests` and `pr open` does not
// rerun the tests; any other move does. Real git, rebase included; docker and gh are fakes.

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

const PKG = "packages/lib/package.json";
const pkg = (version, extra = {}) =>
  `${JSON.stringify({ name: "lib", version, private: true, type: "module", main: "index.js", license: "MIT", ...extra }, null, 2)}\n`;

const git = (dir, ...args) =>
  execFileSync(
    "git",
    ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
    { encoding: "utf8", stdio: "pipe" },
  ).trim();

/** Commit *files* (path to text, null deletes) on origin/main from the source clone. */
function onMain(fx, files) {
  const source = path.join(fx.root, "repos", "app");
  git(source, "fetch", "-q", "origin", "main");
  git(source, "switch", "-q", "--detach", "origin/main");
  for (const [rel, text] of Object.entries(files)) {
    const file = path.join(source, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (text === null) fs.rmSync(file);
    else fs.writeFileSync(file, text);
  }
  git(source, "add", "-A");
  git(source, "commit", "-q", "-m", "on main");
  git(source, "push", "-q", "origin", "HEAD:main");
}

/** What `changeset version` commits: the bump, its changelog and the consumed changeset. */
const RELEASE = {
  [PKG]: pkg("1.0.1"),
  "packages/lib/CHANGELOG.md": "# lib\n\n## 1.0.1\n",
  ".changeset/tidy-cats.md": null,
};

const execs = (fx) =>
  fs
    .readFileSync(fx.dockerLog, "utf8")
    .split("\n")
    .filter((c) => c.startsWith("exec ")).length;

/** Gate the branch after *edit*, move main by *move*, *tamper*, then `pr open`: its output and the container commands it ran. */
async function openAfter(move, edit = () => {}, tamper = () => {}) {
  let result;
  await withFixtureWorkspace(
    async (fx) => {
      await withReporter(collectingReporter(), () =>
        initWorkspace({}, fx.workspace, { build: false }),
      );
      // The package and its pending changeset, under the branch before the gate runs.
      onMain(fx, { [PKG]: pkg("1.0.0"), ".changeset/tidy-cats.md": "---\n---\n" });
      git(fx.repo, "fetch", "-q", "origin", "main");
      git(fx.repo, "rebase", "-q", "origin/main");
      edit(fx);
      const g = await gateTests(fx.workspace);
      assert.equal(g.ok, true, g.lines.join("\n"));
      const before = execs(fx);
      assert.ok(before > 0, "the gate ran its test row");
      onMain(fx, move);
      tamper(fx);
      const r = await openPrs(fx.workspace, undefined, undefined, { wait: false });
      const out = r.lines.join("\n");
      assert.equal(r.ok, true, out);
      git(fx.repo, "merge-base", "--is-ancestor", "origin/main", "HEAD"); // throws unless pr open rebased
      result = { out, ran: execs(fx) - before };
    },
    { gate: true },
  );
  return result;
}

const MOVED_BY_BUMPS = /✓ tests: origin\/main moved only by version bumps since the recorded pass/;
const RERUN = /✓ tests: rerunning — origin\/main moved since the recorded pass/;

test("a version bump on main: pr open rebases onto it and runs no test row (SW-1545)", async () => {
  const { out, ran } = await openAfter(RELEASE);
  assert.match(out, MOVED_BY_BUMPS);
  assert.match(out, /✓ tests: reused the passing gate from /);
  assert.equal(ran, 0, out);
});

test("a version bump with a code change beside it reruns the tests (SW-1545)", async () => {
  const { out, ran } = await openAfter({ ...RELEASE, "packages/lib/other.js": "code\n" });
  assert.match(out, RERUN);
  assert.ok(ran > 0, out);
});

test("a dependency changed beside the version reruns the tests (SW-1545)", async () => {
  const { out, ran } = await openAfter({
    ...RELEASE,
    [PKG]: pkg("1.0.1", { dependencies: { left: "2.0.0" } }),
  });
  assert.match(out, RERUN);
  assert.ok(ran > 0, out);
});

// An agent can write the record, so what isn't a sha never reaches git, where it could be an option.
// Each value names the same object as the sha it replaces: git would take it, and the pass would be reused.
for (const forged of [{ base_sha: "origin/main~1" }, { tree: "tested" }])
  test(`a record whose ${Object.keys(forged)[0]} is not a sha reruns the tests (SW-1545)`, async () => {
    const { out, ran } = await openAfter(RELEASE, undefined, (fx) => {
      git(fx.repo, "tag", "tested"); // the files the gate tested; pr open then rebases
      const file = path.join(fx.workspace, ".werkmeister", "logs", "gate-pass-app.json");
      const record = JSON.parse(fs.readFileSync(file, "utf8"));
      fs.writeFileSync(file, JSON.stringify({ ...record, ...forged }));
    });
    assert.match(out, RERUN);
    assert.ok(ran > 0, out);
  });

test("a branch that edits the bumped package.json itself reruns the tests (SW-1545)", async () => {
  const { out, ran } = await openAfter(RELEASE, (fx) => {
    // Far enough from the version line to rebase without a conflict.
    fs.writeFileSync(path.join(fx.repo, PKG), pkg("1.0.0", { license: "ISC" }));
    git(fx.repo, "commit", "-q", "-am", "edit package.json");
  });
  assert.match(out, RERUN);
  assert.ok(ran > 0, out);
});
