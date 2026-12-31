// SW-1570: `pr rebase` rebased in the person's own worktree and amended each commit with `git commit -a`, so an
// edit made there while regenerate: ran was committed, and one made before a stop was reset away by the abort.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { rebasePrs } from "../dist/pr_lifecycle.js";
import { withSandboxHome } from "./fixtures.mjs";

const ident = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
};
const git = (cwd, ...args) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: "pipe",
    env: { ...process.env, ...ident },
  }).trim();
const COUNT = "ls src | wc -l | tr -d ' ' > gen.txt";
const EDIT = "echo mine > note.txt";

/**
 * Run `pr rebase` on a worktree with two commits (and a fixup of the first) behind a moved main. *edit* runs in
 * the worktree each time the fake docker runs regenerate:, *after*'s functions once that git command has returned.
 * *narrow*: main stops ignoring cache/, which the worktree holds. *untrack*: main deletes gen2.txt.
 */
async function rebase(opts) {
  const { fold, regenerate = COUNT, edit = EDIT, conflict, narrow, untrack, after = {} } = opts;
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pr-rebase-edit-")));
  const src = path.join(tmp, "repos", "app");
  const ws = path.join(tmp, "ws", "demo");
  const wt = path.join(ws, "app");
  const bin = path.join(tmp, "bin");
  const add = (dir, files, msg) => {
    for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), text);
    execFileSync("sh", ["-c", COUNT], { cwd: dir });
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", msg);
  };
  try {
    git(tmp, "init", "-q", "--bare", "-b", "main", path.join(tmp, "origin.git"));
    git(tmp, "clone", "-q", path.join(tmp, "origin.git"), src);
    fs.mkdirSync(path.join(src, "src"));
    fs.writeFileSync(path.join(src, ".gitattributes"), "gen.txt linguist-generated merge=union\n");
    fs.writeFileSync(path.join(src, ".gitignore"), "cache/\n");
    const base = { "src/m0": "m0", "note.txt": "later\n", "both.txt": "base\n" };
    add(src, { ...base, ...(untrack && { "gen2.txt": "g\n" }) }, "base");
    git(src, "push", "-q", "origin", "main");
    fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
    fs.writeFileSync(path.join(ws, ".werkmeister", "workspace.yml"), "feature: demo\n");
    git(src, "worktree", "add", "-q", "-b", `${os.userInfo().username}/demo`, wt, "origin/main");
    add(wt, { "src/a": "a" }, "SW-1 adds a");
    add(wt, { "src/b": "b", ...(conflict && { "both.txt": "ours\n" }) }, "SW-2 adds b");
    if (fold) add(wt, { "src/c": "c" }, "fixup! SW-1 adds a");
    if (narrow) {
      fs.mkdirSync(path.join(wt, "cache"));
      fs.writeFileSync(path.join(wt, "cache", "café"), "x");
      fs.writeFileSync(path.join(src, ".gitignore"), "");
    }
    if (untrack) git(src, "rm", "-q", "gen2.txt");
    add(src, { "src/m1": "m1", ...(conflict && { "both.txt": "theirs\n" }) }, "main moves");
    git(src, "push", "-q", "origin", "main");
    const before = git(wt, "rev-parse", "HEAD");

    fs.mkdirSync(bin);
    const inspect = JSON.stringify([
      { Config: { Image: "img" }, Mounts: [{ Type: "bind", Source: wt, Destination: "/app" }] },
    ]);
    fs.writeFileSync(
      path.join(bin, "docker"),
      [
        "#!/bin/sh",
        `[ "$1" != inspect ] || { printf '%s' '${inspect}'; exit 0; }`,
        // The cleanup's chown, called when the tests don't run as root: these files are this user's already.
        'case " $* " in *":/app "*) ;; *) exit 0 ;; esac',
        // The person's shell has none of what the rebase's exec exports.
        `(unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE; cd '${wt}' && ${edit})`,
        'while [ "$1" != img ]; do shift; done; shift',
        'exec sh "$@"',
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    const run = async (cmd, args) => {
      const r = spawnSync(cmd, args, {
        encoding: "utf8",
        env: { ...process.env, ...ident, PATH: `${bin}:${process.env.PATH}` },
      });
      for (const [sub, fn] of Object.entries(after))
        if (cmd === "git" && args.includes(sub) && !args.includes("--abort")) fn(wt);
      return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
    };
    const services = { api: { repo: "app", ...(regenerate && { regenerate }) } };
    // A copy that regenerates is in the werkmeister home, any other in the temp folder: this run's own, as test
    // files run in parallel.
    let copies = [];
    const temp = path.join(tmp, "temp");
    fs.mkdirSync(temp);
    const outer = process.env.TMPDIR;
    process.env.TMPDIR = temp;
    const r = await withSandboxHome(
      async (home) => {
        const done = await rebasePrs(ws, "app", { services, run }, fold);
        copies = fs.readdirSync(home).filter((f) => f.startsWith("regenerate-"));
        return done;
      },
      {
        config: `paths:\n  repos_root: ${path.join(tmp, "repos")}\n  workspaces_root: ${path.join(tmp, "ws")}\n`,
      },
    ).finally(() => {
      if (outer === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = outer;
    });
    return {
      ok: r.ok,
      out: r.lines.join("\n"),
      moved: git(wt, "rev-parse", "HEAD") !== before,
      note: fs.readFileSync(path.join(wt, "note.txt"), "utf8"),
      status: git(wt, "status", "--porcelain"),
      branch: git(wt, "rev-parse", "--abbrev-ref", "HEAD"),
      commits: git(wt, "rev-list", "--reverse", "origin/main..HEAD")
        .split("\n")
        .map((c) => ({
          subject: git(wt, "log", "-1", "--format=%s", c),
          note: git(wt, "show", `${c}:note.txt`),
          gen: git(wt, "show", `${c}:gen.txt`),
          want: String(git(wt, "ls-tree", "--name-only", `${c}:src`).split("\n").length),
        })),
      copies: [...copies, ...fs.readdirSync(temp)],
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function assertEditKept(r) {
  for (const c of r.commits)
    assert.equal(c.note, "later", `the edit is in ${c.subject}:\n${r.out}`);
  assert.equal(r.note, "mine\n", `the edit was erased:\n${r.out}`);
  assert.equal(r.status, "M note.txt");
  assert.equal(r.ok, false, r.out);
  assert.equal(r.moved, false, "the branch is as it was");
  assert.deepEqual(r.copies, []);
}

for (const fold of [false, true]) {
  const cmd = `pr rebase${fold ? " --autosquash" : ""}`;

  test(`${cmd}: an edit made while regenerate: runs is in no commit and stays in the worktree`, async () => {
    const r = await rebase({ fold });
    assertEditKept(r);
    assert.match(r.out, /the worktree changed while .* so its result was dropped:\n ?M note\.txt/);
    assert.ok(
      r.out.endsWith(
        `\nThe branch was not moved. Commit any edit of yours, then rerun werkmeister ${cmd} app.`,
      ),
      r.out,
    );
  });

  test(`${cmd}: an edit made while a regenerate: that fails runs is not erased`, async () => {
    const r = await rebase({ fold, regenerate: `${COUNT}; exit 3` });
    assertEditKept(r);
    assert.match(r.out, /fix the regenerate: failure above/);
  });

  test(`${cmd}: with no edit, each commit on the branch holds the regenerated file`, async () => {
    const r = await rebase({ fold, edit: "true" });
    assert.equal(r.ok, true, r.out);
    assert.equal(r.status, "");
    assert.equal(r.branch, `${os.userInfo().username}/demo`);
    assert.deepEqual(
      r.commits.map((c) => c.subject),
      ["SW-1 adds a", "SW-2 adds b"],
    );
    for (const c of r.commits) assert.equal(c.gen, c.want, c.subject);
    assert.deepEqual(r.copies, []);
  });
}

test("an edit made before a later commit conflicts is not erased", async () => {
  const r = await rebase({ conflict: true });
  assertEditKept(r);
  assert.match(r.out, /^conflicts: both\.txt$/m);
});

test("with no regenerate:, an edit made as the rebase stops on a conflict is not erased", async () => {
  const r = await rebase({
    conflict: true,
    regenerate: "",
    after: { rebase: (wt) => fs.writeFileSync(path.join(wt, "note.txt"), "mine\n") },
  });
  assertEditKept(r);
  assert.match(r.out, /^conflicts: both\.txt$/m);
});

test("a file regenerate: newly makes is named, since no commit takes it and the copy goes", async () => {
  const r = await rebase({ edit: "true", regenerate: `${COUNT}; echo new > made.txt` });
  assert.equal(r.ok, true, r.out);
  assert.match(r.out, /regenerate: also made made\.txt, which no commit holds/);
  assert.equal(r.status, "");
});

test("a file main stops ignoring is not reported as made by regenerate:", async () => {
  const r = await rebase({ edit: "true", narrow: true });
  assert.equal(r.ok, true, r.out);
  assert.equal(r.status, "?? cache/");
  assert.doesNotMatch(r.out, /also made/);
});

test("a file main untracks but regenerate: still writes is named, since the worktree loses it", async () => {
  const r = await rebase({
    edit: "true",
    untrack: true,
    regenerate: `${COUNT}; echo g > gen2.txt`,
  });
  assert.equal(r.ok, true, r.out);
  assert.match(r.out, /regenerate: also made gen2\.txt, which no commit holds/);
});

test("a commit made while the result is fetched stays the branch's tip", async () => {
  const r = await rebase({
    edit: "true",
    after: { fetch: (wt) => git(wt, "commit", "-q", "--allow-empty", "-m", "SW-3 mine") },
  });
  assert.equal(r.commits.at(-1).subject, "SW-3 mine", r.out);
  assert.equal(r.ok, false, r.out);
});

test("a switch to another branch at the same commit while regenerate: runs leaves that branch alone", async () => {
  const r = await rebase({
    edit: "{ git show-ref -q --verify refs/heads/other || git switch -q -c other; }",
  });
  assert.equal(r.ok, false, r.out);
  assert.equal(r.branch, "other");
  assert.equal(r.moved, false);
});

test("a commit made while regenerate: runs stays the branch's tip", async () => {
  const r = await rebase({
    edit: `{ git diff --quiet HEAD -- note.txt && ${EDIT} && git -c user.name=t -c user.email=t@t commit -qam 'SW-3 mine' || true; }`,
  });
  assert.equal(r.ok, false, r.out);
  assert.equal(r.commits.at(-1).subject, "SW-3 mine");
  assert.equal(r.status, "");
});
