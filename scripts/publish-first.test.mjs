import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { countVersionable, publishPlan } from "./publish-first.mjs";

// A push to main with one changeset pending and main's version on npm.
const today = { unpublished: [], pending: 1, versionable: 1 };

test("main published, changesets pending: nothing hidden, the action versions as today", () => {
  assert.deepEqual(publishPlan(today), { hide: false, restore: false, notices: [] });
});

test("no changesets pending: nothing hidden, the action publishes on its own", () => {
  const plan = publishPlan({ unpublished: ["werkmeister@1.2.3"], pending: 0, versionable: 0 });
  assert.equal(plan.hide, false);
});

test("unpublished version with changesets pending: hide, publish, restore, then version", () => {
  const plan = publishPlan({ ...today, unpublished: ["werkmeister@0.115.1"] });
  assert.equal(plan.hide, true);
  assert.equal(plan.restore, true);
  assert.match(plan.notices[0], /werkmeister@0\.115\.1/);
});

test("only ignored-package changesets on an unpublished version: hide for good, the action publishes (run 46043187201)", () => {
  const plan = publishPlan({ unpublished: ["werkmeister@0.115.1"], pending: 1, versionable: 0 });
  assert.equal(plan.hide, true);
  assert.equal(plan.restore, false);
});

test("only ignored-package changesets on a published version: hidden too, so no empty version PR", () => {
  const plan = publishPlan({ ...today, versionable: 0 });
  assert.equal(plan.hide, true);
  assert.equal(plan.restore, false);
});

test("unreadable .changeset (nulls): nothing hidden", () => {
  const plan = publishPlan({
    unpublished: ["werkmeister@1.0.0"],
    pending: null,
    versionable: null,
  });
  assert.equal(plan.hide, false);
});

const ignore = ["werkmeister-dashboard", "docs-site", "werkmeister-plugin"];

test("countVersionable: a changeset naming only ignored packages is not consumed", () => {
  const plugin = '---\n"werkmeister-plugin": patch\n---\n\nrank retry delay\n';
  assert.equal(countVersionable([plugin], ignore), 0);
});

test("countVersionable: an empty changeset is consumed, as `changeset version` deletes it", () => {
  assert.equal(countVersionable(["---\n---\n"], ignore), 1);
});

test("countVersionable: a released package counts, quoted or not; body text is not front matter", () => {
  const cli = '---\n"werkmeister": minor\nwerkmeister-plugin: patch\n---\n\nfoo: patch\n';
  assert.equal(countVersionable([cli], ignore), 1);
});

// SW-1270: the glue, run as ci.yml's `publish-plan` step runs it: real pnpm on a fixture
// workspace, a fake `npm`, then ci.yml's own Hide and Restore commands.
const script = fileURLToPath(new URL("./publish-first.mjs", import.meta.url));
const ci = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
const pnpm = process.env.PATH.split(delimiter)
  .map((d) => join(d, "pnpm"))
  .find((p) => existsSync(p));
// Without the repo's pin, corepack downloads whichever pnpm it likes: a network call.
const { packageManager } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);

// The person's global signing or hooks must not run on the fixture commit.
const isolated = [
  "user.name=t",
  "user.email=t@t",
  "commit.gpgsign=false",
  "core.hooksPath=/dev/null",
];
const git = (cwd, ...args) =>
  execFileSync("git", [...isolated.flatMap((c) => ["-c", c]), ...args], { cwd });

/** A committed pnpm workspace: public fx-a@1.2.3, private fx-plugin (ignored), these changesets. */
function fixture(changesets) {
  const dir = mkdtempSync(join(tmpdir(), "publish-first-"));
  const files = {
    "package.json": JSON.stringify({ name: "fx-root", private: true, packageManager }),
    "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
    "packages/a/package.json": JSON.stringify({ name: "fx-a", version: "1.2.3" }),
    "packages/plugin/package.json": JSON.stringify({
      name: "fx-plugin",
      version: "0.0.1",
      private: true,
    }),
    ".changeset/config.json": JSON.stringify({ ignore: ["fx-plugin"] }),
    ".changeset/README.md": "not a changeset\n",
    ...Object.fromEntries(Object.entries(changesets).map(([f, t]) => [`.changeset/${f}`, t])),
  };
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  git(dir, "init", "-q");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "fixture");
  return dir;
}

/** Runs the script in `dir` with an `npm` that logs its argv and exits `npmExit` for every spec. */
function runFirst(dir, npmExit) {
  assert.ok(pnpm, "pnpm on PATH");
  // Stub-only PATH: real node and pnpm, fake npm, nothing else.
  const bin = mkdtempSync(join(tmpdir(), "publish-first-bin-"));
  symlinkSync(process.execPath, join(bin, "node"));
  symlinkSync(pnpm, join(bin, "pnpm"));
  const log = `node -e 'require("fs").appendFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)) + "\\n")' "${bin}/npm.log" "$@"`;
  writeFileSync(join(bin, "npm"), `#!/bin/sh\n${log}\nexit ${npmExit}\n`, { mode: 0o755 });
  const output = join(bin, "output");
  writeFileSync(output, "");
  const r = spawnSync(process.execPath, [script], {
    cwd: dir,
    encoding: "utf8",
    timeout: 30_000,
    env: { ...process.env, PATH: bin, GITHUB_OUTPUT: output },
  });
  const lines = (f) => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean) : []);
  return {
    status: r.status,
    stdout: r.stdout,
    stderr: r.stderr,
    outputs: Object.fromEntries(lines(output).map((l) => l.split("="))),
    npmCalls: lines(join(bin, "npm.log")).map((l) => JSON.parse(l)),
  };
}

/** Runs the `run:` line of ci.yml's step `- name: <name>` in `dir`. */
function ciStep(dir, name) {
  const run = ci.match(
    new RegExp(`\\n( +)- name: ${name}\\n(?:\\1 {2}.*\\n)*?\\1 {2}run: (.*)\\n`),
  )?.[2];
  assert.ok(run, `ci.yml has a step named ${name}`);
  execFileSync("sh", ["-c", run], { cwd: dir });
}

const pending = (dir) =>
  readdirSync(join(dir, ".changeset")).filter((f) => f.endsWith(".md") && f !== "README.md");

test("SW-1270: only ignored-package changesets → hide=true restore=false; Hide leaves none", () => {
  const dir = fixture({ "plugin.md": '---\n"fx-plugin": patch\n---\n\nplugin fix\n' });
  const r = runFirst(dir, 1);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.outputs, { hide: "true", restore: "false" });
  assert.match(r.stdout, /::notice::1 pending changeset\(s\) name only ignored packages/);
  ciStep(dir, "Hide pending changesets");
  assert.deepEqual(pending(dir), []);
});

test("SW-1270: unpublished + versionable → hide=true restore=true; Restore brings the changeset back", () => {
  const text = '---\n"fx-a": patch\n---\n\nfix\n';
  const dir = fixture({ "fx-a.md": text });
  const r = runFirst(dir, 1);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.outputs, { hide: "true", restore: "true" });
  assert.match(r.stdout, /::notice::Publishing fx-a@1\.2\.3 before versioning/);
  assert.deepEqual(
    r.npmCalls,
    [["view", "fx-a@1.2.3", "version"]],
    "the private package is skipped",
  );
  ciStep(dir, "Hide pending changesets");
  assert.deepEqual(pending(dir), []);
  ciStep(dir, "Restore the pending changesets");
  assert.deepEqual(pending(dir), ["fx-a.md"]);
  assert.equal(readFileSync(join(dir, ".changeset/fx-a.md"), "utf8"), text);
});

test("SW-1270: published + versionable → nothing hidden, no notice", () => {
  const r = runFirst(fixture({ "fx-a.md": '---\n"fx-a": patch\n---\n\nfix\n' }), 0);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.outputs, { hide: "false", restore: "false" });
  assert.doesNotMatch(r.stdout, /::notice::/);
});

test("SW-1270: ci.yml runs the script as step `publish-plan` and reads its hide and restore", () => {
  assert.match(ci, /\n( +)- id: publish-plan\n\1 {2}run: node scripts\/publish-first\.mjs\n/);
  const read = new Set([...ci.matchAll(/steps\.publish-plan\.outputs\.(\w+)/g)].map((m) => m[1]));
  assert.deepEqual(read, new Set(["hide", "restore"]));
});
