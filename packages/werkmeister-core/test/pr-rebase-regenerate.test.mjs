// SW-1292: after a rebase that moves a union-merged generated file (strategy-jit.snapshot.json), each
// commit touching it failed its snapshot test until it was regenerated and amended by hand (rule 5).
// `pr rebase` runs the registry's regenerate: at each rebased commit.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { rebasePrs } from "../dist/pr_lifecycle.js";
import { withSandboxHome } from "./fixtures.mjs";

const ident = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"];
const git = (cwd, ...args) =>
  execFileSync("git", [...ident, ...args], { cwd, encoding: "utf8", stdio: "pipe" }).trim();
// gen.txt counts src/: two sides that each add a file both write the same new count, so a union
// merge keeps a stale count (or both lines), as the line-merged snapshot did.
const REGEN = "ls src | wc -l | tr -d ' ' > gen.txt";
// SW-1368: `inspect` is the Engine's JSON; the regenerate step is `docker run --rm … --entrypoint sh img -c …`.
const FAKE_DOCKER = [
  "#!/bin/sh",
  'd="$(dirname "$0")"',
  `[ "$1" != inspect ] || { printf '[{"Config":{"Image":"img"},"Mounts":[{"Type":"bind","Source":"%s","Destination":"/app"}]}]' "$(cat "$d/mount")"; exit 0; }`,
  'while [ "$1" != img ]; do shift; done; shift',
  'exec sh "$@"',
  "",
].join("\n");

/** A repo `app` under repos_root, the workspace's worktree of it two commits ahead, and main moved by one. */
function setup() {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pr-rebase-")));
  const origin = path.join(tmp, "origin.git");
  const src = path.join(tmp, "repos", "app");
  const ws = path.join(tmp, "ws", "demo");
  const wt = path.join(ws, "app");
  const add = (dir, file, msg) => {
    fs.writeFileSync(path.join(dir, "src", file), file);
    execFileSync("sh", ["-c", REGEN], { cwd: dir });
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", msg);
  };
  git(tmp, "init", "-q", "--bare", "-b", "main", origin);
  git(tmp, "clone", "-q", origin, src);
  fs.mkdirSync(path.join(src, "src"));
  fs.writeFileSync(path.join(src, ".gitattributes"), "gen.txt linguist-generated merge=union\n");
  add(src, "m0", "base");
  git(src, "push", "-q", "origin", "main");
  fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
  fs.writeFileSync(path.join(ws, ".werkmeister", "workspace.yml"), "feature: demo\n");
  git(src, "worktree", "add", "-q", "-b", `${os.userInfo().username}/demo`, wt, "origin/main");
  add(wt, "a", "SW-1 adds a");
  add(wt, "b", "SW-2 adds b");
  add(src, "m1", "main moves");
  git(src, "push", "-q", "origin", "main");
  // A stub-only docker: `inspect` prints a container whose /app is bin/mount; `run … img` is dropped
  // and the rest (the with-temp-home wrapper and the regenerate command) runs here, in the rebase
  // step's cwd, as the container would at /app.
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "mount"), wt);
  fs.writeFileSync(path.join(bin, "docker"), FAKE_DOCKER, { mode: 0o755 });
  return { tmp, ws, wt, bin };
}

const deps = (bin, services) => ({
  services,
  run: async (cmd, args) => {
    const r = spawnSync(cmd, args, {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@t",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@t",
      },
    });
    return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  },
});

/** Each commit on the branch past origin/main: its subject, its gen.txt, and the count it should hold. */
const commits = (wt) =>
  git(wt, "rev-list", "--reverse", "origin/main..HEAD")
    .split("\n")
    .map((c) => ({
      subject: git(wt, "log", "-1", "--format=%s", c),
      gen: git(wt, "show", `${c}:gen.txt`),
      want: String(git(wt, "ls-tree", "--name-only", `${c}:src`).split("\n").length),
    }));

async function run(services, mount, pushed) {
  const fx = setup();
  if (pushed) git(fx.wt, "push", "-q", "origin", "HEAD");
  if (mount) fs.writeFileSync(path.join(fx.bin, "mount"), mount);
  try {
    return await withSandboxHome(
      async () => ({
        result: await rebasePrs(fx.ws, "app", deps(fx.bin, services)),
        commits: commits(fx.wt),
      }),
      {
        config: `paths:\n  repos_root: ${path.join(fx.tmp, "repos")}\n  workspaces_root: ${path.join(fx.tmp, "ws")}\n`,
      },
    );
  } finally {
    fs.rmSync(fx.tmp, { recursive: true, force: true });
  }
}

test("pr rebase regenerates a generated file at each rebased commit", async () => {
  const { result, commits: after } = await run({ api: { repo: "app", regenerate: REGEN } });
  assert.equal(result.ok, true, result.lines.join("\n"));
  assert.match(result.lines[0], /^app: rebased onto origin\/main:/);
  assert.match(
    result.lines[0],
    /Regenerated gen\.txt at each commit with api's regenerate: in a throwaway container of demo-api's image/,
  );
  assert.deepEqual(
    after.map((c) => c.subject),
    ["SW-1 adds a", "SW-2 adds b"],
  );
  for (const c of after) assert.equal(c.gen, c.want, c.subject);
});

// SW-1729: the gate waits for the review of the push, as rule 5 says; a branch never pushed has none to wait for.
test("pr rebase names the push and its review before the gate only on a pushed branch", async () => {
  const services = { api: { repo: "app", regenerate: REGEN } };
  const { result: pushed } = await run(services, undefined, true);
  assert.match(
    pushed.lines[0],
    /Next: werkmeister pr push app, then, once its automated review is in \(rule 5\), werkmeister pr gate --tests\./,
  );
  const { result: local } = await run(services);
  assert.match(local.lines[0], /Next: werkmeister pr gate --tests\./);
});

test("with no regenerate: in the registry it rebases, leaves the stale file and says so", async () => {
  const { result, commits: after } = await run({ api: { repo: "app" } });
  assert.equal(result.ok, true, result.lines.join("\n"));
  assert.match(
    result.lines[0],
    /changes generated gen\.txt, and no service of app has a regenerate:/,
  );
  // The bug: the union merge keeps a count no commit's src/ holds.
  assert.notEqual(after[0].gen, after[0].want);
});

// SW-1358: the regenerate step runs the branch's own build, so it runs under `with-temp-home --clean-home`.
test("a regenerate: that writes its HOME's .werkmeister fails the rebase, which is aborted", async () => {
  const { result, commits: after } = await run({
    api: { repo: "app", regenerate: `mkdir -p "$HOME/.werkmeister" && ${REGEN}` },
  });
  assert.equal(result.ok, false, result.lines.join("\n"));
  // Printed only under --clean-home.
  assert.match(result.lines[0], /with-temp-home: the command wrote \$HOME\/\.werkmeister/);
  assert.deepEqual(
    after.map((c) => c.subject),
    ["SW-1 adds a", "SW-2 adds b"],
  );
});

test("a container whose /app is another worktree is refused, and nothing is rewritten", async () => {
  const { result, commits: after } = await run(
    { api: { repo: "app", regenerate: REGEN } },
    "/elsewhere/features/other/app",
  );
  assert.equal(result.ok, false);
  assert.match(
    result.lines[0],
    /refused: demo-api's \/app is \/elsewhere\/features\/other\/app, not /,
  );
  assert.equal(after.length, 2);
});

// SW-1279: the generated file conflicts too, but its union merge never stops; the hand-written one must.
test("a conflict in a hand-written file still aborts the rebase and names only that file", async () => {
  const fx = setup();
  const src = path.join(fx.tmp, "repos", "app");
  try {
    for (const dir of [fx.wt, src]) {
      fs.writeFileSync(
        path.join(dir, "help.md"),
        `written in ${path.basename(path.dirname(dir))}\n`,
      );
      git(dir, "add", "-A");
      git(dir, "commit", "-qm", "SW-3 help");
    }
    git(src, "push", "-q", "origin", "main");
    const before = git(fx.wt, "rev-parse", "HEAD");
    const { ok, lines } = await withSandboxHome(
      () => rebasePrs(fx.ws, "app", deps(fx.bin, { api: { repo: "app", regenerate: REGEN } })),
      {
        config: `paths:\n  repos_root: ${path.join(fx.tmp, "repos")}\n  workspaces_root: ${path.join(fx.tmp, "ws")}\n`,
      },
    );
    assert.equal(ok, false);
    assert.match(lines[0], /failed: the rebase stopped and was aborted.*\nconflicts: help\.md\n/);
    assert.equal(git(fx.wt, "rev-parse", "HEAD"), before);
    assert.equal(git(fx.wt, "status", "--porcelain"), "");
  } finally {
    fs.rmSync(fx.tmp, { recursive: true, force: true });
  }
});

test("each file this repo's regenerate: writes is merge=union, so a rebase reaches the regenerate step", () => {
  const attrs = fs.readFileSync(path.join(import.meta.dirname, "../../../.gitattributes"), "utf8");
  const marked = (attr) =>
    [...attrs.matchAll(new RegExp(`^(\\S+) ${attr}$`, "gm"))].map((m) => m[1]).sort();
  // regenerate: does not write the lockfile.
  assert.deepEqual(
    marked("merge=union"),
    marked("linguist-generated").filter((f) => f !== "pnpm-lock.yaml"),
  );
});
