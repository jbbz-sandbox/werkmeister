// SW-1127: `metrics rebuild` keeps the usage cache when the record branches can't be read; SW-1212: it caches each branch's work_type.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { sandboxHome } from "../dist/config.js";
import { rebuildMetrics } from "../dist/metrics_rebuild.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { withSandboxHome } from "./fixtures.mjs";

const git = (cwd, ...a) =>
  execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...a], {
    cwd,
    encoding: "utf8",
  }).trim();

const TEAM_CONFIG = { config: "paths:\n  repos_root: ~/repos\n  workspaces_root: ~/ws\n" };

/** An origin with one record branch per entry of *branches* ({ name, email, files }) and the shared checkout cloned from it. */
function teamRepo(branches) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "team-")));
  const work = path.join(root, "work");
  fs.mkdirSync(work);
  git(work, "init", "-q", "-b", "main");
  const commitAs = (email, files) => {
    for (const [rel, body] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(work, rel)), { recursive: true });
      fs.writeFileSync(path.join(work, rel), `${body}\n`);
    }
    git(work, "add", "-A");
    git(work, "-c", `user.email=${email}`, "-c", "user.name=n", "commit", "-q", "-m", "c");
  };
  commitAs("t@t", { "README.md": "scaffold" });
  for (const b of branches) {
    git(work, "checkout", "-q", "-b", b.name, "main");
    commitAs(b.email, b.files);
  }
  git(work, "checkout", "-q", "main");
  const origin = path.join(root, "origin.git");
  git(root, "clone", "-q", "--bare", work, origin);
  fs.mkdirSync(path.join(os.homedir(), "repos"));
  git(root, "clone", "-q", origin, path.join(os.homedir(), "repos", "sandbox-workspace"));
  fs.mkdirSync(path.join(os.homedir(), "ws"));
  return root;
}

/** A `git` first on PATH that logs each call's args to `<dir>/calls`, and fails `cat-file` when *failCatFile*, or only a batch read whose input names *failRead*. */
function gitShim(dir, { failCatFile = false, failRead = "" } = {}) {
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "git"),
    `#!/bin/sh
echo "$*" >> "${dir}/calls"
${failCatFile ? `case " $* " in *" cat-file "*) echo "fatal: boom" >&2; exit 128 ;; esac` : ""}
${failRead ? `case " $* " in *" cat-file "*) input=$(cat); case "$input" in *"${failRead}"*) echo "fatal: boom" >&2; exit 128 ;; esac; printf '%s\\n' "$input" | exec "${real}" "$@" ;; esac` : ""}
exec "${real}" "$@"
`,
    { mode: 0o755 },
  );
  const prev = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${prev}`;
  return {
    calls: () => fs.readFileSync(path.join(dir, "calls"), "utf8").split("\n").filter(Boolean),
    restore: () => {
      process.env.PATH = prev;
    },
  };
}

const usageJson = (workspace) =>
  JSON.stringify({ schema: 1, workspace, closedAt: "2026-11-18T07:00:00.000Z" });

// SW-1127: a failed `cat-file --batch` read must not wipe the usage cache the report reads.
test("a failed cat-file read keeps the old usage cache and warns (SW-1127)", async () => {
  await withSandboxHome(async (home) => {
    const root = teamRepo([
      { name: "b/ws-b", email: "b@x", files: { "usage.json": usageJson("ws-b") } },
    ]);
    const cache = path.join(sandboxHome(), "metrics", "usage-branches.jsonl");
    assert.ok(cache.startsWith(home));
    fs.mkdirSync(path.dirname(cache), { recursive: true });
    const old = `${JSON.stringify({ workspace: "ws-old", closedAt: "2026-11-01T00:00:00.000Z", by: "o@x" })}\n`;
    fs.writeFileSync(cache, old);
    const shim = gitShim(path.join(root, "shim"), { failCatFile: true });
    const out = collectingReporter();
    try {
      await withReporter(out, () => rebuildMetrics());
    } finally {
      shim.restore();
      fs.rmSync(root, { recursive: true, force: true });
    }
    assert.equal(fs.readFileSync(cache, "utf8"), old, "cache unchanged");
    assert.match(out.text(), /usage\.json[\s\S]*keep/i, "says the old cache is kept");
  }, TEAM_CONFIG);
});

test("the usage cache takes each branch's work_type from its workspace.yml, else unknown (SW-1212)", async () => {
  await withSandboxHome(async (home) => {
    const yml = ".werkmeister/workspace.yml";
    const root = teamRepo([
      {
        name: "a/ws-a",
        email: "a@x",
        files: { "usage.json": usageJson("ws-a"), [yml]: "work_type: bugfix" },
      },
      { name: "b/ws-b", email: "b@x", files: { "usage.json": usageJson("ws-b") } },
      {
        name: "c/ws-c",
        email: "c@x",
        files: { "usage.json": usageJson("ws-c"), [yml]: "issue_id: SW-1" },
      },
      {
        name: "d/ws-d",
        email: "d@x",
        files: { "usage.json": usageJson("ws-d"), [yml]: "work_type: [" },
      },
    ]);
    try {
      await withReporter(collectingReporter(), () => rebuildMetrics());
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
    const cache = path.join(sandboxHome(), "metrics", "usage-branches.jsonl");
    assert.ok(cache.startsWith(home));
    const rows = fs
      .readFileSync(cache, "utf8")
      .trimEnd()
      .split("\n")
      .map((l) => JSON.parse(l));
    assert.deepEqual(rows.map((u) => [u.workspace, u.by, u.work_type]).sort(), [
      ["ws-a", "a@x", "bugfix"],
      ["ws-b", "b@x", "unknown"], // no workspace.yml
      ["ws-c", "c@x", "unknown"], // a yml with no work_type: not guessed
      ["ws-d", "d@x", "unknown"], // unparsable
    ]);
  }, TEAM_CONFIG);
});

test("the usage cache counts each branch's postmortem.md problems, null with none (SW-403)", async () => {
  await withSandboxHome(async (home) => {
    const table =
      "| # | Problem | Source | Cause | Agreed change | Action |\n|---|---|---|---|---|---|\n| 1 | a | b | c | d | e |\n| 2 | a | b | c | d | e |";
    const root = teamRepo([
      {
        name: "a/ws-a",
        email: "a@x",
        files: { "usage.json": usageJson("ws-a"), "postmortem.md": table },
      },
      {
        name: "b/ws-b",
        email: "b@x",
        files: { "usage.json": usageJson("ws-b"), "postmortem.md": "Problems: none" },
      },
      { name: "c/ws-c", email: "c@x", files: { "usage.json": usageJson("ws-c") } },
    ]);
    try {
      await withReporter(collectingReporter(), () => rebuildMetrics());
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
    const cache = path.join(sandboxHome(), "metrics", "usage-branches.jsonl");
    assert.ok(cache.startsWith(home));
    const rows = fs
      .readFileSync(cache, "utf8")
      .trimEnd()
      .split("\n")
      .map((l) => JSON.parse(l));
    assert.deepEqual(rows.map((u) => [u.workspace, u.postmortemProblems]).sort(), [
      ["ws-a", 2],
      ["ws-b", 0],
      ["ws-c", null],
    ]);
  }, TEAM_CONFIG);
});

test("a failed postmortem.md read keeps the cached problem counts (SW-403)", async () => {
  await withSandboxHome(async (home) => {
    const table =
      "| # | Problem | Source | Cause | Agreed change | Action |\n|---|---|---|---|---|---|\n| 1 | a | b | c | d | e |";
    const root = teamRepo([
      {
        name: "a/ws-a",
        email: "a@x",
        files: { "usage.json": usageJson("ws-a"), "postmortem.md": table },
      },
      {
        name: "b/ws-b",
        email: "b@x",
        files: { "usage.json": usageJson("ws-b"), "postmortem.md": "Problems: none" },
      },
    ]);
    const cache = path.join(sandboxHome(), "metrics", "usage-branches.jsonl");
    assert.ok(cache.startsWith(home));
    const counts = () =>
      fs
        .readFileSync(cache, "utf8")
        .trimEnd()
        .split("\n")
        .map((l) => JSON.parse(l))
        .map((u) => [u.workspace, u.postmortemProblems])
        .sort();
    const out = collectingReporter();
    try {
      await withReporter(collectingReporter(), () => rebuildMetrics());
      assert.deepEqual(counts(), [
        ["ws-a", 1],
        ["ws-b", 0],
      ]);
      const shim = gitShim(path.join(root, "shim"), { failRead: "postmortem.md" });
      try {
        await withReporter(out, () => rebuildMetrics());
      } finally {
        shim.restore();
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
    assert.deepEqual(counts(), [
      ["ws-a", 1],
      ["ws-b", 0],
    ]);
    assert.match(out.text(), /postmortem\.md/, "warns about the failed read");
  }, TEAM_CONFIG);
});
