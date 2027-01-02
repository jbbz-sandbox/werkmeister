// SW-1754: an agent or a container can replace the `.git` of a workspace folder or a code worktree. `init --prune-context`,
// the run's metrics, abandon and close-out run on the host, so they must run no git there that the new `.git` steers.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { writeCoverageSnapshot } from "../dist/coverage.js";
import { resolveIssueStatuses } from "../dist/issue_status.js";
import { recordEvent } from "../dist/metrics.js";
import { closeOut, defaultDeps } from "../dist/pr_lifecycle.js";
import { execRun, ownWorktree } from "../dist/pr_state.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { firstFill, runStart, stageDoneTimes } from "../dist/run_history.js";
import { commitAndPush, removeWorkspace } from "../dist/sandbox.js";
import { reportLeftovers, strategyById } from "../dist/strategies/index.js";
import { withSandboxHome } from "./fixtures.mjs";

Object.assign(process.env, {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
});
const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
const user = os.userInfo().username;
const SKILL = ".claude/skills/w9r-research/SKILL.md";
const STAGE = "01_reproduce";

/** The workspace `demo` as `workspace new` makes it, with one commit of its own and a code worktree. */
async function withWorkspace(fn) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "host-git-")));
  const clone = (name) => {
    const origin = path.join(tmp, `${name}.git`);
    const src = path.join(tmp, "repos", name);
    git(tmp, "init", "-q", "--bare", "-b", "main", origin);
    git(tmp, "clone", "-q", origin, src);
    fs.writeFileSync(path.join(src, ".gitignore"), "/code/\n");
    git(src, "add", "-A");
    git(src, "commit", "-qm", "base");
    git(src, "push", "-q", "origin", "main");
    return src;
  };
  try {
    const record = clone("record");
    const app = clone("app");
    const ws = path.join(tmp, "ws", "demo");
    const code = path.join(ws, "code", "app");
    git(record, "worktree", "add", "-q", "-b", `${user}/demo`, ws, "origin/main");
    const write = (rel, text) => {
      fs.mkdirSync(path.dirname(path.join(ws, rel)), { recursive: true });
      fs.writeFileSync(path.join(ws, rel), text);
    };
    write(SKILL, "x\n");
    write(`stages/${STAGE}/output/repro.md`, "x\n");
    write("postmortem.md", "Problems: none\n");
    write(".werkmeister/workspace.yml", "feature: demo\nissue_id: o/app#7\n");
    git(ws, "add", "-A", "-f");
    git(ws, "commit", "-qm", "init");
    git(app, "worktree", "add", "-q", "-b", `${user}/demo`, code, "origin/main");
    const marker = path.join(tmp, "planted-ran");
    const script = path.join(tmp, "planted.sh");
    fs.writeFileSync(script, `#!/bin/sh\necho ran >> '${marker}'\nexit 1\n`, { mode: 0o755 });
    await withSandboxHome(() => fn({ tmp, ws, code, record, app, script, marker }), {
      config: `paths:\n  workspaces_root: ${path.join(tmp, "ws")}\n  repos_root: ${path.join(tmp, "repos")}\n`,
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Replaces *dir*'s `.git` with a repo holding the same files, clean, whose config names a command for a status and a log. */
function swap(dir, w) {
  fs.rmSync(path.join(dir, ".git"));
  git(dir, "init", "-q", "-b", "planted-branch");
  git(dir, "add", "-A", "-f");
  git(dir, "commit", "-qm", "base");
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  // `git log` runs gpg.program on a signed commit when log.showSignature is on.
  const signed = [
    `tree ${git(dir, "rev-parse", "HEAD^{tree}")}`,
    `parent ${git(dir, "rev-parse", "HEAD")}`,
    "author t <t@t> 1000000000 +0000",
    "committer t <t@t> 1000000000 +0000",
    "gpgsig -----BEGIN PGP SIGNATURE-----",
    " ",
    " x",
    " -----END PGP SIGNATURE-----",
    "",
    "planted",
    "",
  ].join("\n");
  const sha = execFileSync("git", ["hash-object", "-t", "commit", "-w", "--stdin"], {
    cwd: dir,
    input: signed,
    encoding: "utf8",
  }).trim();
  git(dir, "update-ref", "HEAD", sha);
  git(dir, "config", "log.showSignature", "true");
  git(dir, "config", "gpg.program", w.script);
  git(dir, "config", "core.fsmonitor", w.script);
  fs.rmSync(w.marker, { force: true });
}
const ran = (w) => fs.existsSync(w.marker);
const quiet = async (fn) => {
  const reporter = collectingReporter();
  const value = await withReporter(reporter, fn);
  return { value, text: reporter.text() };
};
const prune = (w) =>
  quiet(async () => reportLeftovers(w.ws, strategyById("jit"), strategyById("icm"), true));

/** Close-out with a fake tracker and no real removal; returns the comments it posted. */
async function close(opts) {
  const comments = [];
  const deps = {
    ...defaultDeps(),
    tracker: {
      id: "github",
      fetchIssue: async () => ({ ref: "o/app#7", status: "OPEN" }),
      updateIssue: async (_ref, { comment }) => comments.push(comment),
    },
    statuses: resolveIssueStatuses({}, "github"),
    terminals: async () => [],
    remove: async () => ({ output: "removed" }),
  };
  const error = await quiet(() => closeOut("demo", opts, deps)).then(
    () => null,
    (e) => e,
  );
  return { comments: comments.join("\n"), error };
}

test("--prune-context runs no git on a swapped .git, and deletes nothing (SW-1754)", () =>
  withWorkspace(async (w) => {
    swap(w.ws, w);
    const { text } = await prune(w);
    assert.ok(!ran(w), "the planted command ran");
    assert.ok(fs.existsSync(path.join(w.ws, SKILL)), "a file git cannot put back was deleted");
    assert.match(text, /Kept .*w9r-research/);
  }));

test("--prune-context still deletes a tracked, clean path with the workspace's own .git (SW-1754)", () =>
  withWorkspace(async (w) => {
    const { text } = await prune(w);
    assert.ok(!fs.existsSync(path.join(w.ws, SKILL)), text);
  }));

test("--prune-context keeps a path that holds a submodule, and runs no git in it (SW-1754)", () =>
  withWorkspace(async (w) => {
    const dir = path.dirname(SKILL);
    const sub = path.join(w.ws, dir, "sub");
    fs.mkdirSync(sub);
    git(sub, "init", "-q");
    git(sub, "commit", "-q", "--allow-empty", "-m", "x");
    git(w.ws, "add", "-f", dir);
    git(w.ws, "commit", "-qm", "sub");
    git(sub, "config", "core.fsmonitor", w.script);
    const { text } = await prune(w);
    assert.ok(!ran(w), "the planted command ran");
    assert.match(text, /Kept .*w9r-research/);
    assert.ok(fs.existsSync(path.join(w.ws, SKILL)));
  }));

test("the run's start runs no git on a swapped .git (SW-1754)", () =>
  withWorkspace(async (w) => {
    swap(w.ws, w);
    const start = runStart(w.ws);
    assert.ok(!ran(w), "the planted command ran");
    assert.equal(start, null, "the planted commit's time");
  }));

test("a stage's first fill runs no git on a swapped .git (SW-1754)", () =>
  withWorkspace(async (w) => {
    swap(w.ws, w);
    const fill = firstFill(w.ws, STAGE);
    assert.ok(!ran(w), "the planted command ran");
    assert.equal(fill, null);
  }));

test("the coverage snapshot runs no git in a code worktree whose .git was swapped (SW-1754)", () =>
  withWorkspace(async (w) => {
    const count = { total: 4, covered: 1, pct: 25 };
    const entry = { lines: count, branches: count, functions: count, statements: count };
    fs.mkdirSync(path.join(w.code, "coverage"));
    fs.writeFileSync(
      path.join(w.code, "coverage", "coverage-summary.json"),
      JSON.stringify({ total: entry }),
    );
    swap(w.code, w);
    const { value, text } = await quiet(async () =>
      writeCoverageSnapshot(w.ws, [{ dir: "app", base: "main" }]),
    );
    assert.ok(!ran(w), "the planted command ran");
    assert.equal(value, null);
    assert.match(text, /skipped app/);
  }));

test("the run's start and stage times are read from the workspace's own .git (SW-1754)", () =>
  withWorkspace(async (w) => {
    assert.equal(runStart(w.ws), Date.parse(git(w.ws, "log", "-1", "--format=%aI")));
    assert.equal(firstFill(w.ws, STAGE)?.commit, git(w.ws, "rev-parse", "HEAD"));
  }));

test("abandon puts no branch name from a swapped .git in the issue's comment (SW-1754)", () =>
  withWorkspace(async (w) => {
    swap(w.ws, w);
    const { comments } = await close({ abandon: "not needed" });
    assert.ok(!ran(w), "the planted command ran");
    assert.match(comments, /Abandoned, not shipped: not needed/);
    assert.doesNotMatch(comments, /planted-branch/);
  }));

test("abandon names the workspace's own record branch in the comment (SW-1754)", () =>
  withWorkspace(async () => {
    const { comments } = await close({ abandon: "not needed" });
    assert.ok(comments.includes(`postmortem.md on branch ${user}/demo`), comments);
  }));

test("close --no-pr runs no git in a code worktree whose .git was swapped (SW-1754)", () =>
  withWorkspace(async (w) => {
    swap(w.code, w);
    const { error } = await close({ noPr: "a spike" });
    assert.ok(!ran(w), "the planted command ran");
    assert.match(String(error?.message), /app/);
  }));

test("the removal runs no git in a code worktree whose .git was swapped, and keeps the folder (SW-1754)", () =>
  withWorkspace(async (w) => {
    swap(w.code, w);
    const error = await quiet(() => removeWorkspace("demo", { closedOut: true })).then(
      () => null,
      (e) => e,
    );
    assert.ok(!ran(w), "the planted command ran");
    assert.match(String(error?.message), /NOT deleted/);
    assert.ok(fs.existsSync(w.code));
  }));

// An adopted PR's branch doesn't name its workspace.
for (const branch of [`${user}/demo-b`, "alice/fix"])
  test(`the removal pushes no other workspace's ${branch === "alice/fix" ? "adopted " : ""}branch through a copied .git (SW-1754)`, () =>
    withWorkspace(async (w) => {
      const other = path.join(path.dirname(w.ws), "demo-b", "code", "app");
      git(w.app, "worktree", "add", "-q", "-b", branch, other, "origin/main");
      git(other, "commit", "-q", "--allow-empty", "-m", "theirs");
      fs.copyFileSync(path.join(other, ".git"), path.join(w.code, ".git"));
      await assert.rejects(
        quiet(() => removeWorkspace("demo", { closedOut: true })),
        /NOT deleted[\s\S]*app: shares its git folder with \S*demo-b\/code\/app;/,
      );
      assert.equal(git(w.app, "ls-remote", "origin", `refs/heads/${branch}`), "");
      assert.ok(fs.existsSync(w.code));
    }));

test("the removal refuses a branch that another worktree has checked out too (SW-1754)", () =>
  withWorkspace(async (w) => {
    const other = path.join(path.dirname(w.ws), "demo-b", "code", "app");
    git(w.app, "worktree", "add", "-q", "-b", "alice/fix", other, "origin/main");
    git(w.code, "checkout", "-q", "--ignore-other-worktrees", "alice/fix");
    fs.appendFileSync(path.join(w.code, ".gitignore"), "x\n");
    await assert.rejects(
      quiet(() => removeWorkspace("demo", { closedOut: true })),
      /NOT deleted[\s\S]*app: on alice\/fix, which \S*demo-b\/code\/app has checked out/,
    );
    assert.equal(git(w.app, "ls-remote", "origin", "refs/heads/alice/fix"), "");
  }));

for (const state of ["rebase", "stacked rebase", "bisect"])
  test(`the removal refuses a branch that another worktree has in a ${state} (SW-1754)`, () =>
    withWorkspace(async (w) => {
      const other = path.join(path.dirname(w.ws), "demo-b", "code", "app");
      git(w.app, "worktree", "add", "-q", "-b", "alice/fix", other, "origin/main");
      for (const n of [1, 2]) git(other, "commit", "-q", "--allow-empty", "-m", `theirs ${n}`);
      if (state === "stacked rebase") {
        git(other, "checkout", "-q", "-b", "alice/part2");
        git(other, "commit", "-q", "--allow-empty", "-m", "part 2");
      }
      if (state !== "bisect")
        assert.throws(() =>
          git(other, "rebase", "--update-refs", "--exec", "false", "--force-rebase", "HEAD~2"),
        );
      else {
        git(other, "bisect", "start", "HEAD", "HEAD~2");
        git(other, "checkout", "-q", "--detach");
      }
      git(w.code, "checkout", "-q", "--ignore-other-worktrees", "alice/fix");
      await assert.rejects(
        quiet(() => removeWorkspace("demo", { closedOut: true })),
        /NOT deleted[\s\S]*app: on alice\/fix, which a rebase or bisect in \S+ holds/,
      );
      assert.equal(git(w.app, "ls-remote", "origin", "refs/heads/alice/fix"), "");
    }));

test("the removal refuses a copied .git whose own folder is no workspace's code folder (SW-1754)", () =>
  withWorkspace(async (w) => {
    const other = path.join(w.tmp, "elsewhere");
    git(w.app, "worktree", "add", "-q", "-b", "alice/fix", other, "origin/main");
    fs.copyFileSync(path.join(other, ".git"), path.join(w.code, ".git"));
    await assert.rejects(
      quiet(() => removeWorkspace("demo", { closedOut: true })),
      /NOT deleted[\s\S]*app: on alice\/fix, which \S*elsewhere has checked out/,
    );
    assert.equal(git(w.app, "ls-remote", "origin", "refs/heads/alice/fix"), "");
  }));

test("the removal refuses a code folder whose .git is a copy of the workspace's own (SW-1754)", () =>
  withWorkspace(async (w) => {
    fs.copyFileSync(path.join(w.ws, ".git"), path.join(w.code, ".git"));
    await assert.rejects(
      quiet(() => removeWorkspace("demo", { closedOut: true })),
      /NOT deleted[\s\S]*app: shares its git folder with \S*ws\/demo;/,
    );
  }));

test("the removal takes a link to its own code folder for no other workspace (SW-1754)", () =>
  withWorkspace(async (w) => {
    fs.symlinkSync(w.code, path.join(path.dirname(w.ws), "app-link"));
    await quiet(() => removeWorkspace("demo", { closedOut: true }));
    assert.ok(!fs.existsSync(w.ws));
  }));

for (const other of ["demo-b", "de"])
  test(`the removal refuses a code worktree switched to the branch of the workspace ${other} (SW-1754)`, () =>
    withWorkspace(async (w) => {
      fs.mkdirSync(path.join(path.dirname(w.ws), other));
      git(w.code, "checkout", "-q", "-b", `${user}/${other}`);
      await assert.rejects(
        quiet(() => removeWorkspace("demo", { closedOut: true })),
        new RegExp(`NOT deleted[\\s\\S]*${other}, a branch of the workspace ${other}`),
      );
    }));

// Workspaces and source clones share a root by default.
for (const workspace of [false, true])
  test(`the removal ${workspace ? "still counts a workspace whose .git is a clone's" : "takes a source clone in the workspaces root for no workspace"} (SW-1754)`, () =>
    withWorkspace(async (w) => {
      const api = path.join(path.dirname(w.ws), "api");
      git(w.tmp, "init", "-q", api);
      if (workspace) {
        fs.mkdirSync(path.join(api, ".werkmeister"));
        fs.writeFileSync(path.join(api, ".werkmeister", "workspace.yml"), "feature: api\n");
      }
      git(w.code, "checkout", "-q", "-b", `${user}/api-fix`);
      const error = await quiet(() => removeWorkspace("demo", { closedOut: true })).then(
        () => null,
        (e) => e,
      );
      if (workspace) assert.match(String(error?.message), /a branch of the workspace api/);
      else assert.equal(error, null);
      assert.equal(fs.existsSync(w.ws), workspace);
    }));

test("the removal counts a rebase or bisect state it can't read as holding the branch (SW-1754)", () =>
  withWorkspace(async (w) => {
    const other = path.join(w.tmp, "elsewhere");
    git(w.app, "worktree", "add", "-q", "--detach", other, "origin/main");
    fs.mkdirSync(path.join(git(other, "rev-parse", "--absolute-git-dir"), "BISECT_START"));
    await assert.rejects(
      quiet(() => removeWorkspace("demo", { closedOut: true })),
      /NOT deleted[\s\S]*which a rebase or bisect in \S+ holds/,
    );
  }));

test("the removal refuses a code worktree whose HEAD can't be read (SW-1754)", () =>
  withWorkspace(async (w) => {
    fs.writeFileSync(path.join(git(w.code, "rev-parse", "--absolute-git-dir"), "HEAD"), "x\n");
    await assert.rejects(
      quiet(() => removeWorkspace("demo", { closedOut: true })),
      /NOT deleted[\s\S]*app: can't read its HEAD/,
    );
  }));

test("with extensions.worktreeConfig on, the removal names that and not a folder to delete (SW-1754)", () =>
  withWorkspace(async (w) => {
    git(w.app, "config", "extensions.worktreeConfig", "true");
    const error = await quiet(() => removeWorkspace("demo", { closedOut: true })).then(
      () => null,
      (e) => e,
    );
    assert.match(String(error?.message), /NOT deleted.*--unset extensions\.worktreeConfig/);
    assert.doesNotMatch(error.message, /delete that folder|not this workspace's own/);
  }));

for (const opts of [{ abandon: "not needed" }, {}])
  test(`${opts.abandon ? "abandon" : "close"} refuses a swapped code worktree before it touches the issue (SW-1754)`, () =>
    withWorkspace(async (w) => {
      // A spike with no PR file is done without one.
      const yml = path.join(w.ws, ".werkmeister", "workspace.yml");
      fs.writeFileSync(yml, `${fs.readFileSync(yml, "utf8")}\nwork_type: spike\n`);
      swap(w.code, w);
      const { comments, error } = await close(opts);
      assert.match(String(error?.message), /NOT deleted[\s\S]*app/);
      assert.equal(comments, "");
      assert.ok(!fs.existsSync(path.join(w.ws, "closeout.md")));
      assert.ok(!ran(w), "the planted command ran");
    }));

test("the handoff keeps to the checked git folder when .git is swapped after the check (SW-1754)", () =>
  withWorkspace(async (w) => {
    const { pin } = ownWorktree(w.ws, "app", execRun);
    swap(w.code, w);
    await quiet(() => commitAndPush(w.code, undefined, [], { push: false, pin }));
    assert.ok(!ran(w), "the planted command ran");
  }));

test("stage times run no git on a swapped .git (SW-1754)", () =>
  withWorkspace(async (w) => {
    const commit = git(w.ws, "rev-parse", "HEAD");
    recordEvent({ event: "stage.done", workspace: "demo", stage: STAGE, commit });
    assert.equal(stageDoneTimes(w.ws).size, 1);
    swap(w.ws, w);
    assert.equal(stageDoneTimes(w.ws).size, 0);
    assert.ok(!ran(w), "the planted command ran");
  }));

test("the removal passes a code worktree left detached on its base (SW-1754)", () =>
  withWorkspace(async (w) => {
    git(w.code, "checkout", "-q", "--detach");
    await quiet(() => removeWorkspace("demo", { closedOut: true }));
    assert.ok(!fs.existsSync(w.ws));
  }));

test("close --no-pr and the removal work with the code worktree's own .git (SW-1754)", () =>
  withWorkspace(async (w) => {
    const { error } = await close({ noPr: "a spike" });
    assert.equal(error, null);
    await quiet(() => removeWorkspace("demo", { closedOut: true }));
    assert.ok(!fs.existsSync(w.ws));
  }));
