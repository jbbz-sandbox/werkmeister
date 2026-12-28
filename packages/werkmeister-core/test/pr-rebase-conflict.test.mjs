// SW-1379: `pr rebase` aborted at a conflict and printed a bare `git rebase`; the commands that finish one
// were refused (`-c core.editor`, `cd`) or matched no allow rule (`commit --no-edit`). The printed steps are run
// here, by another git user and with rebase.updateRefs on, which a plain `git rebase` would let move other branches.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { workspaceAllowRules } from "../dist/harness/claude/hooks_gen.js";
import { autosquash, rebasePrs } from "../dist/pr_lifecycle.js";
import { claudeAllows, withSandboxHome } from "./fixtures.mjs";

const REGEN = "ls src | wc -l | tr -d ' ' > gen.txt";
const env = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
  // No usable editor, as in an agent's shell.
  EDITOR: "false",
  // A person's setting that lets a plain rebase move other branches of the shared clone.
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "rebase.updateRefs",
  GIT_CONFIG_VALUE_0: "true",
};
delete env.GIT_EDITOR;
delete env.VISUAL;
const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: "pipe" }).trim();
// As in pr-rebase-regenerate.test.mjs: `inspect` prints a container on this worktree, `run … img` runs here.
const FAKE_DOCKER = [
  "#!/bin/sh",
  'd="$(dirname "$0")"',
  `[ "$1" != inspect ] || { printf '[{"Config":{"Image":"img"},"Mounts":[{"Type":"bind","Source":"%s","Destination":"/app"}]}]' "$(cat "$d/mount")"; exit 0; }`,
  'while [ "$1" != img ]; do shift; done; shift',
  'exec sh "$@"',
  "",
].join("\n");

/** Runs *fn* on a workspace whose `code/app` holds *ours* as commits and whose origin/main moved by *theirs*. */
async function withConflict(
  { ours, theirs, generated = false, regenerate, merge = " merge=union" },
  fn,
) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pr-rebase-conflict-")));
  const origin = path.join(tmp, "origin.git");
  const src = path.join(tmp, "repos", "app");
  const ws = path.join(tmp, "ws", "demo");
  const wt = path.join(ws, "code", "app");
  const bin = path.join(tmp, "bin");
  const commit = (dir, { files, msg }) => {
    for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), text);
    if (generated) execFileSync("sh", ["-c", REGEN], { cwd: dir });
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "--author=orig <o@o>", "-m", msg);
  };
  try {
    git(tmp, "init", "-q", "--bare", "-b", "main", origin);
    git(tmp, "clone", "-q", origin, src);
    fs.mkdirSync(path.join(src, "src"));
    fs.writeFileSync(path.join(src, ".gitattributes"), `gen.txt linguist-generated${merge}\n`);
    commit(src, { files: { "src/f": "base\n", "src/h": "base\n" }, msg: "base" });
    git(src, "push", "-q", "origin", "main");
    fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
    fs.mkdirSync(path.dirname(wt));
    fs.writeFileSync(path.join(ws, ".werkmeister", "workspace.yml"), "feature: demo\n");
    fs.writeFileSync(path.join(ws, ".env"), "FEATURE=demo\n");
    git(src, "worktree", "add", "-q", "-b", `${os.userInfo().username}/demo`, wt, "origin/main");
    for (const c of ours) commit(wt, c);
    commit(src, theirs);
    git(src, "push", "-q", "origin", "main");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "mount"), wt);
    fs.writeFileSync(path.join(bin, "docker"), FAKE_DOCKER, { mode: 0o755 });
    const deps = {
      services: { api: { repo: "app", ...(regenerate ? { regenerate } : {}) } },
      run: async (cmd, args) => {
        const r = spawnSync(cmd, args, {
          encoding: "utf8",
          env: { ...env, PATH: `${bin}:${process.env.PATH}` },
        });
        return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
      },
    };
    const rebase = async (fold) => {
      const { ok, lines } = await rebasePrs(ws, "app", deps, fold);
      return { ok, out: lines.join("\n") };
    };
    await withSandboxHome(() => fn({ ws, wt, rebase, deps }), {
      config: `paths:\n  repos_root: ${path.join(tmp, "repos")}\n  workspaces_root: ${path.join(tmp, "ws")}\n`,
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const TRAILER = "Co-Authored-By: X <x@x>";
const TWO = {
  ours: [
    { files: { "src/f": "a\n", "src/a": "a" }, msg: `SW-1 a\n\n# Why\n#1 a.\n\n${TRAILER}` },
    { files: { "src/h": "b\n", "src/b": "b" }, msg: "SW-2 b\n\nWhy b." },
  ],
  theirs: { files: { "src/f": "m\n", "src/h": "m\n", "src/m": "m" }, msg: "main moves" },
};

const STEPS = `Finish by hand from the workspace root, each command on its own, as written (no cd, -c or &&):
  git -C code/app rebase --no-update-refs origin/main
Never hand-merge a generated file: take main's copy and regenerate it.
One marked merge=union in .gitattributes is never named as a conflict: at each stop, check every \`linguist-generated\` file in \`git -C code/app diff --cached --stat\` too.
At each stop, resolve the files it names, then:
  git -C code/app add <file>
  git -C code/app commit -C REBASE_HEAD
  git -C code/app rebase --continue
If the commit says there is nothing to commit, go on to rebase --continue. Done at "Successfully rebased".`;
const REGENERATE = `The branch changes generated gen.txt: in a conflict there keep the base's side (the HEAD half). After the rebase, regenerate at each commit (the second command asks first):
  git -C code/app commit --fixup HEAD --allow-empty
  werkmeister pr rebase --autosquash app`;

const steps = (out) => out.slice(out.indexOf("Finish by hand"));
const commands = (out) =>
  [...steps(out).matchAll(/^ {2}((?:git|werkmeister) .+)$/gm)].map((m) => m[1]);
const sh = (cwd, cmd) => spawnSync("sh", ["-c", cmd], { cwd, env, encoding: "utf8" });
/** Each commit past origin/main as author and message. */
const messages = (wt) =>
  git(wt, "log", "--reverse", "--format=%an: %B%x00", "origin/main..HEAD")
    .split("\0")
    .map((m) => m.trim())
    .filter(Boolean);

/** Runs the printed git steps from *ws* until no rebase is in progress. */
function finish(ws, wt, out) {
  const [start, add, commit, next] = commands(out);
  sh(ws, start);
  const state = path.join(git(wt, "rev-parse", "--absolute-git-dir"), "rebase-merge");
  for (let i = 0; i < 3 && fs.existsSync(state); i++) {
    for (const f of git(wt, "diff", "--name-only", "--diff-filter=U").split("\n")) {
      // Stage 2 is the base's side during a rebase, as the text says to keep in a generated file.
      const text = f === "gen.txt" ? `${git(wt, "show", `:2:${f}`)}\n` : "resolved\n";
      fs.writeFileSync(path.join(wt, f), text);
      const r = sh(ws, add.replace("<file>", f));
      assert.equal(r.status, 0, r.stderr);
    }
    const c = sh(ws, commit);
    assert.equal(c.status, 0, c.stderr);
    sh(ws, next);
  }
  assert.ok(!fs.existsSync(state), "the rebase finished");
}

test("a conflict prints the steps, each with an allow rule in both modes", async () => {
  await withConflict(TWO, async ({ ws, rebase }) => {
    const { ok, out } = await rebase();
    assert.equal(ok, false);
    assert.match(out, /^conflicts: src\/f$/m);
    assert.equal(steps(out), STEPS);
    assert.equal(commands(out).length, 4);
    for (const autonomous of [true, false]) {
      const allow = workspaceAllowRules(ws, autonomous);
      for (const cmd of commands(out))
        assert.ok(claudeAllows(allow, cmd), `autonomous=${autonomous}: ${cmd}`);
    }
  });
});

test("the printed steps finish the rebase with no editor, keep author and message, move no other branch", async () => {
  await withConflict(TWO, async ({ ws, wt, rebase }) => {
    git(wt, "branch", "parked", "HEAD~1");
    const parked = git(wt, "rev-parse", "parked");
    finish(ws, wt, (await rebase()).out);
    assert.deepEqual(
      messages(wt),
      TWO.ours.map((c) => `orig: ${c.msg}`),
    );
    assert.equal(git(wt, "rev-list", "--count", "HEAD..origin/main"), "0");
    assert.equal(git(wt, "rev-parse", "parked"), parked);
  });
});

for (const merge of [" merge=union", ""])
  test(`a branch with a generated file${merge} also gets the fixup that regenerates it at each commit`, async () => {
    // Two files on main, so without the union driver gen.txt itself conflicts.
    const theirs = { ...TWO.theirs, files: { ...TWO.theirs.files, "src/m2": "m" } };
    await withConflict(
      { ...TWO, theirs, generated: true, regenerate: REGEN, merge },
      async ({ ws, wt, rebase, deps }) => {
        const { out } = await rebase();
        assert.match(out, merge ? /^conflicts: src\/f$/m : /^conflicts: gen\.txt, src\/f$/m);
        assert.equal(steps(out), `${STEPS}\n${REGENERATE}`);
        finish(ws, wt, out);
        const fixup = commands(out)[4];
        for (const autonomous of [true, false])
          assert.ok(claudeAllows(workspaceAllowRules(ws, autonomous), fixup), fixup);
        assert.equal(sh(ws, fixup).status, 0);
        // The pre-approved fold runs no build, so it must not swallow the fixup that asks for one.
        const tip = git(wt, "rev-parse", "HEAD");
        const plain = await autosquash(ws, "app", deps);
        assert.equal(plain.ok, false);
        assert.match(
          plain.lines[0],
          /refused: an empty fixup asks for .*run werkmeister pr rebase --autosquash app/,
        );
        assert.equal(git(wt, "rev-parse", "HEAD"), tip);
        const folded = await rebase(true);
        assert.equal(folded.ok, true, folded.out);
        assert.deepEqual(
          messages(wt),
          TWO.ours.map((c) => `orig: ${c.msg}`),
        );
        for (const c of git(wt, "rev-list", "origin/main..HEAD").split("\n"))
          assert.equal(
            git(wt, "show", `${c}:gen.txt`),
            String(git(wt, "ls-tree", "--name-only", `${c}:src`).split("\n").length),
          );
      },
    );
  });

test("with no regenerate: registered the steps end with the by-hand note", async () => {
  await withConflict({ ...TWO, generated: true }, async ({ rebase }) => {
    const { out } = await rebase();
    assert.ok(steps(out).startsWith(`${STEPS}\n`), out);
    assert.match(
      out,
      /no service of app has a regenerate: .*regenerate and amend each commit by hand/,
    );
    assert.doesNotMatch(out, /--autosquash/);
  });
});

test("a failed regenerate: is not a conflict: no steps", async () => {
  const clean = { ...TWO, theirs: { files: { "src/m": "m" }, msg: "main moves" } };
  await withConflict({ ...clean, generated: true, regenerate: "exit 3" }, async ({ rebase }) => {
    const { ok, out } = await rebase();
    assert.equal(ok, false);
    assert.ok(
      out.endsWith(
        "\nNo file conflicts: fix the regenerate: failure above, then rerun werkmeister pr rebase app.",
      ),
      out,
    );
    assert.doesNotMatch(out, /by hand/);
  });
});

test("a fixup that conflicts under --autosquash names the fixup: no steps", async () => {
  const ours = [
    { files: { "src/f": "a\n" }, msg: "SW-1 a" },
    { files: { "src/f": "b\n" }, msg: "SW-2 b" },
    { files: { "src/f": "c\n" }, msg: "fixup! SW-1 a" },
  ];
  await withConflict({ ...TWO, ours }, async ({ rebase }) => {
    const { ok, out } = await rebase(true);
    assert.equal(ok, false);
    assert.match(out, /^conflicts: src\/f$/m);
    assert.ok(
      out.endsWith(
        "\nA commit does not apply cleanly once the fixups are folded: change the fixup, then rerun werkmeister pr rebase --autosquash app.",
      ),
      out,
    );
    assert.doesNotMatch(out, /by hand/);
  });
});
