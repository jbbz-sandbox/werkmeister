// SW-1558: `pr open` ran the registry's regenerate: in the person's own worktree, so an edit made there during
// the run was taken for the command's output and amended into a commit, or reset away when the command failed.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as path from "node:path";
import { test } from "node:test";

import { defaultDeps, openPrs } from "../dist/pr_lifecycle.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
// Both sides write the same new count, so the clean merge is stale and regenerating changes it.
const COUNT = "ls src | wc -l | tr -d ' ' > gen.txt";

/** The fixture's docker, where `run` works in the folder mounted at /app while *edit* runs in the worktree. */
function fakeDocker(fx, edit) {
  const real = fx.env.WERKMEISTER_DOCKER_BIN;
  const bin = path.join(fx.root, "docker-regen");
  const inspect = JSON.stringify([
    { Config: { Image: "img" }, Mounts: [{ Type: "bind", Source: fx.repo, Destination: "/app" }] },
  ]);
  fs.writeFileSync(
    bin,
    [
      "#!/bin/sh",
      `if [ "$1 $#" = "inspect 2" ]; then printf '%s' '${inspect}'; exit 0; fi`,
      `case " $* " in " compose "*" up "*) echo demo-lib >> '${path.join(path.dirname(real), "running")}' ;; esac`,
      `case " $* " in "run "*|" run "*":/app "*) ;; *) exec '${real}' "$@" ;; esac`,
      `(cd '${fx.repo}' && ${edit})`,
      'while [ "$1" != img ]; do case "$1" in *:/app) app=${1%:/app} ;; esac; shift; done; shift',
      'cd "$app" && exec sh "$@"',
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  process.env.WERKMEISTER_DOCKER_BIN = bin;
}

/** main and the branch each add a file to src/ and rewrite gen.txt; the branch also commits note.txt. */
function diverge(fx) {
  const branch = git(fx.repo, "rev-parse", "--abbrev-ref", "HEAD");
  const add = (file, msg) => {
    fs.mkdirSync(path.join(fx.repo, "src"), { recursive: true });
    fs.writeFileSync(path.join(fx.repo, "src", file), file);
    execFileSync("sh", ["-c", COUNT], { cwd: fx.repo });
    git(fx.repo, "add", "-A");
    git(fx.repo, "commit", "-qm", msg);
  };
  git(fx.repo, "switch", "-q", "--detach", "origin/main");
  fs.writeFileSync(path.join(fx.repo, ".gitattributes"), "gen.txt linguist-generated\n");
  add("c1", "base c1");
  git(fx.repo, "push", "-q", "origin", "HEAD:main");
  git(fx.repo, "rebase", "-q", "origin/main", branch);
  add("a", "SW-1 adds a");
  fs.writeFileSync(path.join(fx.repo, "note.txt"), "later\n");
  git(fx.repo, "add", "-A");
  git(fx.repo, "commit", "-qm", "SW-2 adds a note");
  git(fx.repo, "switch", "-q", "--detach", "origin/main");
  add("z", "main moves");
  git(fx.repo, "push", "-q", "origin", "HEAD:main");
  git(fx.repo, "switch", "-q", branch);
}

/** *between*: runs in the worktree after a first `pr open`, before a second one whose result is returned. */
const openWhileEditing = (
  regenerate,
  edit = "echo mine > note.txt",
  { between, setup, after } = {},
) =>
  withFixtureWorkspace(
    async (fx) => {
      diverge(fx);
      await withReporter(collectingReporter(), () =>
        initWorkspace({}, fx.workspace, { build: false }),
      );
      // Ignored in this clone only, and needed by the last test's command.
      fs.appendFileSync(
        git(fx.repo, "rev-parse", "--path-format=absolute", "--git-path", "info/exclude"),
        "dep/\n",
      );
      fs.mkdirSync(path.join(fx.repo, "dep"));
      fs.writeFileSync(path.join(fx.repo, "dep", "x"), "x");
      await setup?.(fx);
      fakeDocker(fx, edit);
      const open = () =>
        openPrs(fx.workspace, undefined, { ...defaultDeps(), sleep: async () => {} });
      let r = await open();
      if (between) {
        between(fx, r.lines.join("\n"));
        fakeDocker(fx, "true");
        r = await open();
      }
      after?.(fx);
      const gate = path.join(fx.workspace, ".werkmeister", ".gate");
      return {
        copies: fs.existsSync(gate) ? fs.readdirSync(gate) : [],
        gen: git(fx.repo, "show", "HEAD:gen.txt"),
        subject: git(fx.repo, "log", "-1", "--format=%s"),
        out: r.lines.join("\n"),
        opened: /^pr create/m.test(
          fs.existsSync(fx.ghLog) ? fs.readFileSync(fx.ghLog, "utf8") : "",
        ),
        note: fs.readFileSync(path.join(fx.repo, "note.txt"), "utf8"),
        committed: git(fx.repo, "show", "HEAD:note.txt"),
        status: git(fx.repo, "status", "--porcelain"),
        committers: git(fx.repo, "log", "--format=%ce", "origin/main..HEAD").split("\n"),
      };
    },
    {
      gate: true,
      services:
        `services:\n  lib: { type: cli, repo: app, path: packages/lib, test: "true", regenerate: ${JSON.stringify(regenerate)} }\n` +
        "repos:\n  app: { services: [lib], path_mappings: { packages/lib: lib }, no_service_paths: [src, gen.txt, note.txt, .gitattributes] }\n",
    },
  );

test("an edit made while regenerate: runs is not committed, and stays in the worktree", async () => {
  const r = await openWhileEditing(COUNT);
  assert.equal(r.committed, "later", `the edit was committed:\n${r.out}`);
  assert.equal(r.note, "mine\n");
  assert.equal(r.status, "M note.txt");
  assert.equal(r.opened, false, r.out);
  assert.match(
    r.out,
    /the worktree changed while lib's regenerate: ran, so its result was dropped/,
  );
  assert.deepEqual(r.copies, []);
});

// The clean-up after a regenerate: deletes each `.git` in its copy, then the copy.
const COPY = path.join(".werkmeister", ".gate", "regenerate-app");
for (const linked of ["", path.dirname(COPY), COPY, path.join(COPY, "app"), path.join(COPY, "git")])
  test(`nothing outside is deleted when the workspace's ${linked || "own folder"} becomes a link while regenerate: runs (SW-1709)`, async () => {
    let left = [];
    const r = await openWhileEditing("true", "sh dep/swap.sh", {
      setup: (fx) => {
        const outside = path.join(fx.root, "outside");
        for (const dir of ["app/proj/.git", "git"])
          fs.mkdirSync(path.join(outside, COPY, dir), { recursive: true });
        const [at, away] = [path.join(fx.workspace, linked), path.join(fx.root, "away")];
        fs.writeFileSync(
          path.join(fx.repo, "dep", "swap.sh"),
          `mv '${at}' '${away}' && ln -s '${path.join(outside, linked)}' '${at}'\n`,
        );
      },
      after: (fx) => {
        const at = path.join(fx.workspace, linked);
        assert.ok(fs.lstatSync(at).isSymbolicLink(), "swapped");
        left = fs.readdirSync(path.join(fx.root, "outside", COPY), { recursive: true });
        fs.rmSync(at);
        fs.renameSync(path.join(fx.root, "away"), at);
      },
    });
    assert.deepEqual(left.sort(), ["app", "app/proj", "app/proj/.git", "git"]);
    assert.match(r.out, /links out of the workspace/);
    assert.equal(r.opened, false, r.out);
  });

test("an edit made while a regenerate: that fails runs is not erased", async () => {
  const r = await openWhileEditing(`${COUNT}; exit 3`);
  assert.equal(r.note, "mine\n", `the edit was erased:\n${r.out}`);
  assert.equal(r.committed, "later");
  assert.equal(r.opened, false, r.out);
});

test("a commit made while regenerate: runs stays the branch's tip", async () => {
  const r = await openWhileEditing(COUNT, "echo mine > note.txt && git commit -qam 'SW-3 mine'");
  assert.equal(r.subject, "SW-3 mine", r.out);
  assert.equal(r.status, "");
  assert.equal(r.opened, false, r.out);
  assert.match(r.out, /the worktree changed while lib's regenerate: ran/);
});

test("with no edit, the copy has the worktree's ignored files, and the result reaches the branch", async () => {
  const r = await openWhileEditing(`test -f dep/x && ${COUNT}`, "true");
  assert.equal(r.opened, true, r.out);
  assert.equal(r.gen, "3");
  assert.equal(r.status, "");
  assert.deepEqual(r.copies, []);
});

test("after a dropped result the rebase is undone, so a rerun regenerates instead of passing a stale file", async () => {
  let first = "";
  const r = await openWhileEditing(COUNT, undefined, {
    between: (fx, out) => {
      first = out;
      git(fx.repo, "commit", "-qam", "SW-2 my edit");
    },
  });
  assert.match(first, /so the rebase was undone/);
  assert.equal(r.opened, true, r.out);
  assert.equal(r.committed, "mine");
  assert.equal(r.gen, "3", `the stale file was pushed:\n${r.out}`);
});

test("a dev server's socket in the worktree does not stop the copy", async () => {
  const server = net.createServer();
  try {
    const r = await openWhileEditing(COUNT, "true", {
      // By a relative path: a socket's absolute one can pass the length limit.
      setup: (fx) =>
        new Promise((resolve, reject) => {
          const cwd = process.cwd();
          process.chdir(path.join(fx.repo, "dep"));
          server.once("error", reject).listen("s.sock", resolve);
          process.chdir(cwd);
        }),
    });
    assert.equal(r.opened, true, r.out);
    assert.equal(r.gen, "3");
  } finally {
    server.close();
  }
});

test("an edit to a file main changed too survives; the rebase stays, and the row says to regenerate by hand", async () => {
  const r = await openWhileEditing(COUNT, "echo mine > src/z");
  assert.equal(r.status, "M src/z");
  assert.equal(r.opened, false, r.out);
  assert.doesNotMatch(r.out, /the rebase was undone/);
  assert.match(r.out, /✗ base: .*gen\.txt: regenerate it with the repo's generator/);
});

test("a regenerate: killed for memory undoes the rebase, so a rerun regenerates", async () => {
  const r = await openWhileEditing(`${COUNT}; exit 137`, "true");
  assert.equal(r.opened, false, r.out);
  assert.match(r.out, /exited 137/);
  assert.match(r.out, /so the rebase was undone/);
});

test("the amended commits keep the identity git picks for the worktree's folder", async () => {
  const r = await openWhileEditing(COUNT, "true", {
    setup: (fx) => {
      // The fixture's own identity variables would win over any config.
      for (const k of ["GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"]) delete process.env[k];
      const work = path.join(fx.root, "work.gitconfig");
      fs.writeFileSync(work, "[user]\n\tname = work\n\temail = work@example.invalid\n");
      fs.writeFileSync(
        path.join(process.env.HOME, ".gitconfig"),
        "[user]\n\tname = home\n\temail = home@example.invalid\n" +
          `[includeIf "gitdir:${git(fx.repo, "rev-parse", "--absolute-git-dir")}"]\n\tpath = ${work}\n`,
      );
    },
  });
  assert.equal(r.opened, true, r.out);
  assert.equal(r.gen, "3");
  assert.deepEqual([...new Set(r.committers)], ["work@example.invalid"]);
});
