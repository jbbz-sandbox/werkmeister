// SW-1350: before any gate row, each code worktree's uncommitted tree (untracked files too) goes to a
// ref in its source repo, through a temporary index: the worktree's status and index stay as they were.

import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { gatePrs, gateTests, openPrs, snapshotWip } from "../dist/pr_lifecycle.js";
import { withSandboxHome } from "./fixtures.mjs";
import { clean, DIFF_API, deps, icmWorkspace } from "./gate-helpers.mjs";

const git = (dir, ...args) =>
  execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
// snapshotWip needs only `run`, with its env passed through as execRun does.
const DEPS = {
  run: (cmd, args, cwd, env) =>
    new Promise((resolve) =>
      execFile(cmd, args, { cwd, env: { ...process.env, ...env } }, (err, stdout, stderr) =>
        resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout, stderr }),
      ),
    ),
};

function repo() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wip-snap-")));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "t");
  fs.writeFileSync(path.join(dir, "a"), "a\n");
  fs.writeFileSync(path.join(dir, "b"), "b\n");
  fs.writeFileSync(path.join(dir, ".gitignore"), "ignored\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "base");
  return dir;
}

/** Modified, staged, staged-then-modified, untracked and ignored files. */
function dirty(dir) {
  fs.writeFileSync(path.join(dir, "a"), "a2\n");
  fs.writeFileSync(path.join(dir, "staged"), "s\n");
  git(dir, "add", "staged");
  fs.writeFileSync(path.join(dir, "b"), "b2\n");
  git(dir, "add", "b");
  fs.writeFileSync(path.join(dir, "b"), "b3\n");
  fs.mkdirSync(path.join(dir, "new"));
  fs.writeFileSync(path.join(dir, "new", "untracked"), "u\n");
  fs.writeFileSync(path.join(dir, "ignored"), "i\n");
}

const files = (dir) =>
  Object.fromEntries(
    ["a", "b", "staged", "new/untracked"].map((f) => [
      f,
      fs.readFileSync(path.join(dir, f), "utf8"),
    ]),
  );
const state = (dir) => ({
  status: git(dir, "status", "--porcelain"),
  cached: git(dir, "diff", "--cached"),
});
const refOf = (row) => /saved uncommitted changes to (\S+) /.exec(row.detail)?.[1];
const refs = (dir, ws) =>
  git(dir, "for-each-ref", "--format=%(refname)", `refs/werkmeister/wip/${ws}/`)
    .split("\n")
    .filter(Boolean);

test("snapshotWip saves modified, staged and untracked files, not ignored ones, on top of HEAD", async () => {
  const dir = repo();
  try {
    dirty(dir);
    const want = files(dir);
    const row = await snapshotWip(dir, "ws", DEPS);
    assert.equal(row.ok, true);
    const ref = refOf(row);
    assert.match(ref, /^refs\/werkmeister\/wip\/ws\/\d{8}T\d{9}Z$/, row.detail);
    assert.equal(git(dir, "rev-parse", `${ref}^`), git(dir, "rev-parse", "HEAD"));
    for (const [f, text] of Object.entries(want))
      assert.equal(`${git(dir, "show", `${ref}:${f}`)}\n`, text);
    assert.doesNotMatch(git(dir, "ls-tree", "-r", "--name-only", ref), /^ignored$/m);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("snapshotWip leaves git status and the index unchanged", async () => {
  const dir = repo();
  try {
    dirty(dir);
    const before = state(dir);
    await snapshotWip(dir, "ws", DEPS);
    assert.deepEqual(state(dir), before);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a deleted worktree is restored from the ref", async () => {
  const dir = repo();
  try {
    dirty(dir);
    const want = files(dir);
    const ref = refOf(await snapshotWip(dir, "ws", DEPS));
    for (const f of fs.readdirSync(dir))
      if (f !== ".git") fs.rmSync(path.join(dir, f), { recursive: true });
    git(dir, "checkout", ref, "--", ".");
    assert.deepEqual(files(dir), want);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("only the newest `keep` snapshots of a workspace are kept; another workspace's stay", async () => {
  const dir = repo();
  try {
    fs.writeFileSync(path.join(dir, "b"), "other\n");
    const other = refOf(await snapshotWip(dir, "other", DEPS, 1));
    const made = [];
    for (let i = 0; i < 7; i++) {
      fs.writeFileSync(path.join(dir, "a"), `v${i}\n`);
      made.push(refOf(await snapshotWip(dir, "ws", DEPS, 5)));
      // The ref name is the time to the ms; two in one ms would share it.
      await new Promise((r) => setTimeout(r, 2));
    }
    assert.deepEqual(refs(dir, "ws").sort(), made.slice(2).sort());
    assert.deepEqual(refs(dir, "other"), [other]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("after HEAD moved on, cherry-pick --no-commit applies only the saved changes", async () => {
  const dir = repo();
  try {
    fs.writeFileSync(path.join(dir, "a"), "a2\n");
    fs.writeFileSync(path.join(dir, "untracked"), "u\n");
    const ref = refOf(await snapshotWip(dir, "ws", DEPS));
    git(dir, "checkout", "--", ".");
    fs.rmSync(path.join(dir, "untracked"));
    fs.writeFileSync(path.join(dir, "b"), "upstream\n");
    git(dir, "commit", "-qam", "upstream");
    git(dir, "cherry-pick", "--no-commit", ref);
    assert.equal(fs.readFileSync(path.join(dir, "a"), "utf8"), "a2\n");
    assert.equal(fs.readFileSync(path.join(dir, "untracked"), "utf8"), "u\n");
    assert.equal(fs.readFileSync(path.join(dir, "b"), "utf8"), "upstream\n");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a rerun on the same tree writes no second ref, so it can't push out an older one", async () => {
  const dir = repo();
  try {
    dirty(dir);
    const first = refOf(await snapshotWip(dir, "ws", DEPS));
    const again = await snapshotWip(dir, "ws", DEPS);
    assert.equal(again.detail, `unchanged since ${first}`);
    assert.deepEqual(refs(dir, "ws"), [first]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a clean worktree writes no ref", async () => {
  const dir = repo();
  try {
    const row = await snapshotWip(dir, "ws", DEPS);
    assert.deepEqual(row, { name: "snapshot", ok: true, detail: "nothing uncommitted" });
    assert.deepEqual(refs(dir, "ws"), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a repo with no HEAD only says so; the row stays ok", async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wip-snap-")));
  try {
    git(dir, "init", "-q");
    const row = await snapshotWip(dir, "ws", DEPS);
    assert.equal(row.ok, true);
    assert.match(row.detail, /^could not save uncommitted changes — /);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const SHAS = [
  [/git -C \S+ write-tree$/, { stdout: `${"a".repeat(40)}\n` }],
  [/git -C \S+ rev-parse HEAD\^\{tree\}$/, { stdout: `${"b".repeat(40)}\n` }],
  [/git -C \S+ commit-tree /, { stdout: `${"c".repeat(40)}\n` }],
];
const SAVED =
  /^ {2}✓ snapshot: saved uncommitted changes to refs\/werkmeister\/wip\/pr-life-\w+\/\S+ /m;

for (const [label, call] of [
  ["pr gate", (ws, d) => gatePrs(ws, undefined, d)],
  ["pr gate --tests", (ws, d) => gateTests(ws, undefined, d)],
  ["pr open", (ws, d) => openPrs(ws, undefined, d)],
]) {
  test(`${label} saves the snapshot before its rows and prints the ref`, async () => {
    const ws = icmWorkspace();
    try {
      const d = deps([DIFF_API, ...SHAS]);
      const { lines } = await withSandboxHome(() => call(ws, d));
      const report = lines.join("\n");
      assert.match(report, SAVED, report);
      assert.match(lines[1], /✓ snapshot: /, report);
      assert.ok(
        d.calls.some((c) => / update-ref refs\/werkmeister\/wip\//.test(c)),
        report,
      );
    } finally {
      clean(ws);
    }
  });
}
