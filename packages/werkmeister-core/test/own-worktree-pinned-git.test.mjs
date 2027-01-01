// SW-1679: `pr push`, autosquash, the rebase and review threads check a worktree's git folder, then run git on the
// host. A workspace can write the `.git` file and that folder's `commondir`, so neither may choose git's config:
// one that sets `core.fsmonitor` runs a command here.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import {
  autosquash,
  defaultDeps,
  openPrs,
  pushPrs,
  readPrFiles,
  rebasePrs,
  threadVerdict,
} from "../dist/pr_lifecycle.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

/** Newer git starts maintenance in the background after a commit or a fetch, and it races `plant`'s copy (SW-1770). */
const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "maintenance.auto=false", ...args], { cwd, encoding: "utf8" }).trim();

/** An open PR of two commits, and `plant`: a git folder on the same branch whose config leaves a marker when git runs its commands. */
async function openPr(fx) {
  await withReporter(collectingReporter(), () => initWorkspace({}, fx.workspace, { build: false }));
  const commit = (file, msg) => {
    fs.writeFileSync(path.join(fx.repo, file), `${msg}\n`);
    git(fx.repo, "add", file);
    git(fx.repo, "commit", "-qm", msg);
  };
  commit("one.txt", "SW-1 first");
  commit("two.txt", "SW-2 second");
  const open = await openPrs(fx.workspace, undefined, undefined, { wait: false });
  assert.equal(open.ok, true, open.lines.join("\n"));

  const gitdir = git(fx.repo, "rev-parse", "--absolute-git-dir");
  const common = git(fx.repo, "rev-parse", "--path-format=absolute", "--git-common-dir");
  const marker = path.join(fx.root, "planted-ran");
  const script = path.join(fx.root, "planted.sh");
  fs.writeFileSync(script, `#!/bin/sh\necho ran >> '${marker}'\nexit 1\n`, {
    mode: 0o755,
  });
  const planted = path.join(fx.root, "planted");
  /** Copied when used, so its refs and index are the worktree's own by then. */
  const plant = () => {
    fs.rmSync(planted, { recursive: true, force: true });
    fs.cpSync(common, planted, { recursive: true });
    for (const f of ["HEAD", "index"]) fs.cpSync(path.join(gitdir, f), path.join(planted, f));
    const set = (key, value) =>
      git(fx.root, "config", "--file", path.join(planted, "config"), key, value);
    set("core.fsmonitor", script);
    // `pr thread` runs no git that starts a command, so its test sees which config it read by the origin.
    set("remote.origin.url", "https://github.com/planted/planted.git");
    return planted;
  };
  return { commit, gitdir, marker, plant };
}

const ATTACKS = {
  "a .git file swapped after the check": (fx, { plant }) =>
    fs.writeFileSync(path.join(fx.repo, ".git"), `gitdir: ${plant()}\n`),
  "a rewritten commondir": (_fx, { gitdir, plant }) =>
    fs.writeFileSync(path.join(gitdir, "commondir"), `${plant()}\n`),
};

/** Dependencies whose first git call is preceded by *attack*, so the check has passed by then. */
function attackedDeps(attack, answers = () => null) {
  const d = defaultDeps();
  let done = false;
  return {
    ...d,
    run: async (bin, args, ...rest) => {
      if (bin === "git" && !done) {
        done = true;
        attack();
      }
      return answers(bin, args) ?? d.run(bin, args, ...rest);
    },
  };
}

test("a planted submodule: neither its config nor .gitmodules runs a command in push, autosquash or rebase (SW-1679)", () =>
  withFixtureWorkspace(
    async (fx) => {
      const pr = await openPr(fx);
      const sub = path.join(fx.repo, "sub");
      git(fx.root, "init", "-q", sub);
      git(
        sub,
        "-c",
        "user.name=s",
        "-c",
        "user.email=s@s",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "s",
      );
      git(fx.repo, "-c", "advice.addEmbeddedRepo=false", "add", "sub");
      const modules = '[submodule "sub"]\n\tpath = sub\n\turl = ./x\n\tignore = none\n';
      fs.writeFileSync(path.join(fx.repo, ".gitmodules"), modules);
      git(fx.repo, "add", ".gitmodules");
      git(fx.repo, "commit", "-qm", "SW-3 sub");
      pr.commit("one.txt", "fixup! SW-1 first");
      git(sub, "config", "core.fsmonitor", path.join(fx.root, "planted.sh"));
      git(fx.repo, "status", "--porcelain");
      assert.ok(fs.existsSync(pr.marker), "a plain status runs it");
      fs.rmSync(pr.marker);
      const fold = await autosquash(fx.workspace);
      assert.match(fold.lines.join("\n"), /folded 1 commit/);
      const push = await pushPrs(fx.workspace);
      // Refused for the added commit, after the status and the lease checks.
      assert.match(push.lines.join("\n"), /added: SW-3 sub/);
      const rebase = await rebasePrs(fx.workspace);
      assert.match(rebase.lines.join("\n"), /nothing to rebase/);
      assert.ok(!fs.existsSync(pr.marker));
    },
    { gate: true, worktrees: true },
  ));

test("a repo with extensions.worktreeConfig on is refused, before any git runs (SW-1679)", () =>
  withFixtureWorkspace(
    async (fx) => {
      const pr = await openPr(fx);
      git(fx.repo, "config", "extensions.worktreeConfig", "true");
      fs.writeFileSync(
        path.join(pr.gitdir, "config.worktree"),
        `[core]\n\tfsmonitor = ${path.join(fx.root, "planted.sh")}\n`,
      );
      const calls = [];
      const real = defaultDeps();
      const d = { ...real, run: (...args) => calls.push(args) && real.run(...args) };
      const results = [
        await pushPrs(fx.workspace, undefined, d),
        await autosquash(fx.workspace, undefined, d),
        await rebasePrs(fx.workspace, undefined, d),
        await threadVerdict(fx.workspace, "app", "PRRT_1", { declined: "no" }, d),
      ];
      for (const r of results) {
        assert.equal(r.ok, false);
        assert.match(r.lines.join("\n"), /refused: .*sets extensions\.worktreeConfig/);
      }
      assert.deepEqual(calls, []);
      assert.ok(!fs.existsSync(pr.marker));
    },
    { gate: true, worktrees: true },
  ));

// Git's own reading of each config is the oracle: refused exactly when git has it on.
test("only a config that turns extensions.worktreeConfig on is refused (SW-1679)", async () => {
  await withFixtureWorkspace(
    async (fx) => {
      await openPr(fx);
      const common = git(fx.repo, "rev-parse", "--path-format=absolute", "--git-common-dir");
      const file = path.join(common, "config");
      const text = fs.readFileSync(file, "utf8");
      const isOn = () => {
        const args = [
          "config",
          "--file",
          file,
          "--type=bool",
          "--get",
          "extensions.worktreeConfig",
        ];
        try {
          return git(fx.root, ...args) === "true";
        } catch {
          return false;
        }
      };
      const cases = {
        '[branch "me/worktreeconfig-fix"]\n\tremote = origin\n': false,
        "[extensions]\n\tworktreeConfig = false\n": false,
        "[extensions]\n\tworktreeconfig=off\n": false,
        "# worktreeConfig = true\n": false,
        '[branch "x"]\n\tmerge = refs/heads/me/worktreeconfig-fix\n': false,
        "[extensions]\r\n\tworktreeConfig = false\r\n": false,
        // Headers git reads that a pattern for them can miss.
        '[a "\\\r"][extensions]worktreeConfig=1\n': true,
        '[a "\\\u2028"][extensions]worktreeConfig=1\n': true,
        '[a "\\\u2029"][extensions]worktreeConfig=1\n': true,
        '[a "#"][extensions]worktreeConfig=1\n': true,
        "[extensions]\n\tworktreeConfig\n": true,
        "[extensions] worktreeConfig = yes\n": true,
        '[branch "a]"][extensions]WorktreeConfig=1\n': true,
        "[extensions]\n\tworktreeConfig = \\\ntrue\n": true,
        "[extensions]\n\tworktreeConfig = false\n\tworktreeConfig = true\n": true,
        "[extensions]\n\tworktreeConfig = true # false\n": true,
      };
      for (const [extra, on] of Object.entries(cases)) {
        fs.writeFileSync(file, text + extra);
        assert.equal(isOn(), on, `git reads ${extra}`);
        const out = (await rebasePrs(fx.workspace)).lines.join("\n");
        assert.match(out, on ? /sets extensions\.worktreeConfig/ : /nothing to rebase/, extra);
      }
    },
    { gate: true, worktrees: true },
  );
});

for (const [name, attack] of Object.entries(ATTACKS)) {
  const opts = { gate: true, worktrees: true };

  test(`${name}: a plain git -C runs the planted command (the attack works)`, () =>
    withFixtureWorkspace(async (fx) => {
      const pr = await openPr(fx);
      attack(fx, pr);
      git(fx.repo, "status", "--porcelain");
      assert.ok(fs.existsSync(pr.marker));
    }, opts));

  test(`${name}: pr autosquash, then pr push, never run the planted command (SW-1679)`, () =>
    withFixtureWorkspace(async (fx) => {
      const pr = await openPr(fx);
      const link = fs.readFileSync(path.join(fx.repo, ".git"), "utf8");
      const commondir = fs.readFileSync(path.join(pr.gitdir, "commondir"), "utf8");
      const restore = () => {
        fs.writeFileSync(path.join(fx.repo, ".git"), link);
        fs.writeFileSync(path.join(pr.gitdir, "commondir"), commondir);
      };
      pr.commit("one.txt", "fixup! SW-1 first");
      const fold = await autosquash(
        fx.workspace,
        undefined,
        attackedDeps(() => attack(fx, pr)),
      );
      assert.ok(!fs.existsSync(pr.marker), "autosquash");
      assert.match(fold.lines.join("\n"), /folded 1 commit/);
      restore();
      // Git finds refs through `commondir`, so that attack's fold moved the planted branch, not this one.
      await autosquash(fx.workspace);
      const push = await pushPrs(
        fx.workspace,
        undefined,
        attackedDeps(() => attack(fx, pr)),
      );
      assert.ok(!fs.existsSync(pr.marker), "push");
      assert.match(push.lines.join("\n"), /pushed /);
    }, opts));

  test(`${name}: pr rebase never runs the planted command (SW-1679)`, () =>
    withFixtureWorkspace(async (fx) => {
      const pr = await openPr(fx);
      // The base moves, so there is a rebase to do.
      const other = path.join(fx.root, "other");
      git(fx.root, "clone", "-q", path.join(fx.root, "remotes/o/app.git"), other);
      fs.writeFileSync(path.join(other, "base.txt"), "moved\n");
      git(other, "add", "base.txt");
      git(other, "-c", "user.name=o", "-c", "user.email=o@x", "commit", "-qm", "main moved");
      git(other, "push", "-q", "origin", "HEAD:main");
      git(fx.repo, "fetch", "-q", "origin", "main");
      const r = await rebasePrs(
        fx.workspace,
        undefined,
        attackedDeps(() => attack(fx, pr)),
      );
      assert.ok(!fs.existsSync(pr.marker));
      assert.match(r.lines.join("\n"), /rebased onto origin\/main/);
    }, opts));

  test(`${name}: pr thread reads the real repo's config, not the planted one (SW-1679)`, () =>
    withFixtureWorkspace(async (fx) => {
      const pr = await openPr(fx);
      const [file] = readPrFiles(fx.workspace);
      const node = {
        id: "PRRT_1",
        isResolved: false,
        isOutdated: true,
        path: "one.txt",
        comments: { nodes: [{ url: `${file.fm.url}#d1`, diffHunk: "@@\n+gone" }] },
      };
      const pullRequest = {
        headRefOid: git(fx.repo, "rev-parse", "HEAD"),
        headRefName: file.fm.branch,
        reviewThreads: { nodes: [node] },
      };
      const stdout = JSON.stringify({ data: { repository: { pullRequest } } });
      const r = await threadVerdict(
        fx.workspace,
        "app",
        "PRRT_1",
        { outdated: "rewritten" },
        attackedDeps(
          () => attack(fx, pr),
          (bin) => (bin === "gh" ? { code: 0, stdout, stderr: "" } : null),
        ),
      );
      assert.ok(!fs.existsSync(pr.marker));
      assert.equal(r.ok, true, r.lines.join("\n"));
    }, opts));
}
