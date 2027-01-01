// SW-1346: `pr autosquash` folded a fixup that changes a generated file under a later commit that also
// changes it, leaving a stale line-merged copy in each commit. The pre-approved `pr autosquash` runs no
// branch code, so it refuses and names `pr rebase --autosquash`, which folds and regenerates at each commit.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { autosquash, rebasePrs } from "../dist/pr_lifecycle.js";
import { withSandboxHome } from "./fixtures.mjs";

const ident = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"];
const git = (cwd, ...args) =>
  execFileSync("git", [...ident, ...args], { cwd, encoding: "utf8", stdio: "pipe" }).trim();
// gen.txt counts src/: folding a file into an earlier commit changes the count every later commit holds.
const REGEN = "ls src | wc -l | tr -d ' ' > gen.txt";

/** A repo `app` under repos_root; the workspace's worktree of it holds two commits and a fixup of the first. */
function setup(readmeFixup = false) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pr-autosquash-regen-")));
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
  if (readmeFixup) {
    // A fixup that changes no generated file: folding it changes no commit's gen.txt.
    fs.writeFileSync(path.join(wt, "README"), "typo fixed\n");
    git(wt, "add", "-A");
    git(wt, "commit", "-qm", "fixup! SW-1 adds a");
  } else add(wt, "c", "fixup! SW-1 adds a");
  // A stub-only docker, as in pr-rebase-regenerate.test.mjs: `inspect` prints a container whose /app is
  // bin/mount (SW-1368); `run … img` is dropped and the rest runs here, in the rebase step's cwd.
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "mount"), wt);
  fs.writeFileSync(
    path.join(bin, "docker"),
    [
      "#!/bin/sh",
      'd="$(dirname "$0")"',
      `[ "$1" != inspect ] || { printf '[{"Config":{"Image":"img"},"Mounts":[{"Type":"bind","Source":"%s","Destination":"/app"}]}]' "$(cat "$d/mount")"; exit 0; }`,
      'while [ "$1" != img ]; do shift; done; shift',
      'exec sh "$@"',
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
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

async function run(fn, readmeFixup = false) {
  const fx = setup(readmeFixup);
  try {
    return await withSandboxHome(async () => ({ result: await fn(fx), commits: commits(fx.wt) }), {
      config: `paths:\n  repos_root: ${path.join(fx.tmp, "repos")}\n  workspaces_root: ${path.join(fx.tmp, "ws")}\n`,
    });
  } finally {
    fs.rmSync(fx.tmp, { recursive: true, force: true });
  }
}

const services = { api: { repo: "app", regenerate: REGEN } };

test("pr rebase --autosquash folds the fixup and regenerates the generated file at each commit", async () => {
  const { result, commits: after } = await run((fx) =>
    rebasePrs(fx.ws, "app", deps(fx.bin, services), true),
  );
  assert.equal(result.ok, true, result.lines.join("\n"));
  assert.match(result.lines[0], /Regenerated gen\.txt at each commit with api's regenerate:/);
  assert.deepEqual(
    after.map((c) => c.subject),
    ["SW-1 adds a", "SW-2 adds b"],
  );
  for (const c of after) assert.equal(c.gen, c.want, c.subject);
});

// The second fails at the commit that adds the submodule: git still looks at the copy after it, for conflicts.
for (const end of ["exit 0", "[ ! -e last ] || exit 3"])
  test(`a regenerate: that writes a submodule's .git runs none of its config on the host (${end}, SW-1679)`, async () => {
    await run(async (fx) => {
      const planted = path.join(fx.tmp, "planted");
      const marker = path.join(fx.tmp, "ran");
      git(fx.tmp, "init", "-q", planted);
      // Newer git's background maintenance adds and removes a file in .git while it is copied (SW-1770).
      git(planted, "-c", "maintenance.auto=false", "commit", "-q", "--allow-empty", "-m", "s");
      const sub = path.join(fx.wt, "sub");
      fs.cpSync(planted, sub, { recursive: true });
      git(fx.wt, "-c", "advice.addEmbeddedRepo=false", "add", "sub");
      fs.writeFileSync(path.join(fx.wt, "last"), "");
      git(fx.wt, "add", "last");
      git(fx.wt, "commit", "-qm", "SW-3 sub");
      fs.rmSync(path.join(sub, ".git"), { recursive: true });
      fs.writeFileSync(`${planted}.sh`, `#!/bin/sh\necho ran >> '${marker}'\nexit 1\n`, {
        mode: 0o755,
      });
      git(planted, "config", "core.fsmonitor", `${planted}.sh`);

      const regenerate = `${REGEN}; rm -rf sub; cp -R '${planted}' sub; ${end}`;
      const r = await rebasePrs(
        fx.ws,
        "app",
        deps(fx.bin, { api: { repo: "app", regenerate } }),
        true,
      );
      assert.equal(r.ok, end === "exit 0", r.lines.join("\n"));
      assert.ok(!fs.existsSync(marker), "the planted command ran");

      fs.cpSync(planted, sub, { recursive: true });
      git(fx.wt, "status", "--porcelain");
      assert.ok(fs.existsSync(marker), "control: a plain status runs it");
    });
  });

test("pr autosquash, pre-approved, runs no regenerate: it refuses, names pr rebase --autosquash and rewrites nothing", async () => {
  const { result, commits: after } = await run((fx) =>
    autosquash(fx.ws, "app", deps(fx.bin, services)),
  );
  assert.equal(result.ok, false, result.lines.join("\n"));
  assert.match(result.lines[0], /werkmeister pr rebase --autosquash app/);
  assert.deepEqual(
    after.map((c) => c.subject),
    ["SW-1 adds a", "SW-2 adds b", "fixup! SW-1 adds a"],
  );
});

test("pr autosquash still folds, pre-approved, a fixup that changes no generated file", async () => {
  const { result, commits: after } = await run(
    (fx) => autosquash(fx.ws, "app", deps(fx.bin, services)),
    true,
  );
  assert.equal(result.ok, true, result.lines.join("\n"));
  assert.deepEqual(
    after.map((c) => c.subject),
    ["SW-1 adds a", "SW-2 adds b"],
  );
});
