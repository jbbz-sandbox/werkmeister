// SW-1762: a record commit reads the index in several git calls, and the workspace can change it between two of them.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { createLogger, withLogger, workspaceLogPath } from "../dist/logger.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { commitAndPushRecord, removeWorkspace } from "../dist/sandbox.js";
import { commitRecord, ensureGeneratedIgnored } from "../dist/worktrees.js";
import { withSandboxHome } from "./fixtures.mjs";

Object.assign(process.env, {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
});
const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
const branch = `${os.userInfo().username}/demo`;

/** A workspace `demo` with two committed files, as `workspace new` makes it. */
async function withWorkspace(fn) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "record-index-")));
  const record = path.join(tmp, "repos", "record");
  const ws = path.join(tmp, "ws", "demo");
  try {
    git(tmp, "init", "-q", "--bare", "-b", "main", path.join(tmp, "record.git"));
    git(tmp, "clone", "-q", path.join(tmp, "record.git"), record);
    for (const file of ["note.md", "other.md"]) fs.writeFileSync(path.join(record, file), "base\n");
    git(record, "add", "-A");
    git(record, "commit", "-qm", "base");
    git(record, "push", "-q", "origin", "HEAD:main");
    git(record, "worktree", "add", "-q", "-b", branch, ws, "origin/main");
    fs.writeFileSync(path.join(ws, "note.md"), "run notes\n");
    await withSandboxHome(() => fn({ tmp, ws }), {
      config: `paths:\n  workspaces_root: ${tmp}/ws\n  repos_root: ${tmp}/repos\n`,
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * Runs *fn* while the workspace runs `git <args>` once, right after the host's first git call that contains *call*.
 * The stub is in both places a git is looked up: PATH, and the `~/.local/bin` that childEnv() puts before it.
 */
async function meanwhile(w, call, args, fn) {
  const bin = path.join(process.env.HOME, ".local", "bin");
  const done = path.join(w.tmp, "meanwhile-done");
  const quote = (s) => `'${s}'`;
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(
    path.join(bin, "git"),
    `#!/bin/sh
${realGit} "$@"
rc=$?
case "$*" in *${quote(call)}*)
  if [ ! -e ${quote(done)} ]; then
    env -u GIT_DIR -u GIT_COMMON_DIR -u GIT_WORK_TREE -u GIT_INDEX_FILE ${realGit} -C ${quote(w.ws)} ${args.map(quote).join(" ")} >&2 && : > ${quote(done)}
  fi ;;
esac
exit $rc
`,
    { mode: 0o755 },
  );
  const { PATH } = process.env;
  process.env.PATH = `${bin}${path.delimiter}${PATH}`;
  const reporter = collectingReporter();
  try {
    await withReporter(reporter, fn);
  } finally {
    process.env.PATH = PATH;
  }
  assert.ok(fs.existsSync(done), `the workspace's git did not run: ${reporter.text()}`);
}

const blob = (w, text) =>
  execFileSync("git", ["hash-object", "-w", "--stdin"], {
    cwd: w.ws,
    input: text,
    encoding: "utf8",
  }).trim();
const quietly = (fn) => withReporter(collectingReporter(), fn);
const subject = (w) => git(w.ws, "log", "-1", "--format=%s");
const LISTING = "ls-files --stage";
const lockOf = (w) => path.join(git(w.ws, "rev-parse", "--absolute-git-dir"), "index.lock");
/** What a record commit told the person, warned or returned. */
const said = async (fn) => {
  const reporter = collectingReporter();
  const value = await withReporter(reporter, fn);
  return { text: `${reporter.text()}${value?.message ?? ""}` };
};
/** Runs *fn* with a git that runs the shell line *first* before each call. */
async function withGit(first, fn) {
  const bin = path.join(process.env.HOME, ".local", "bin");
  fs.mkdirSync(bin, { recursive: true });
  const script = `#!/bin/sh\n${first}\nexec ${realGit} "$@"\n`;
  fs.writeFileSync(path.join(bin, "git"), script, { mode: 0o755 });
  const { PATH } = process.env;
  process.env.PATH = `${bin}${path.delimiter}${PATH}`;
  try {
    return await fn();
  } finally {
    process.env.PATH = PATH;
  }
}
/** Gives the record repo a commit hook that runs the shell line *line*. */
function hook(w, line, name = "pre-commit") {
  const hooks = path.join(w.tmp, "repos", "record", ".git", "hooks");
  fs.mkdirSync(hooks, { recursive: true });
  fs.writeFileSync(path.join(hooks, name), `#!/bin/sh\n${line}\n`, { mode: 0o755 });
}
/** Runs *fn* with a commit hook *name* that hangs, and 3 s for each git call, not 120. */
async function hanging(w, name, fn) {
  hook(w, "echo formatting >&2; exec sleep 30 >/dev/null 2>&1", name);
  process.env.WERKMEISTER_TIMEOUT_SCALE = "0.025";
  try {
    return await fn();
  } finally {
    delete process.env.WERKMEISTER_TIMEOUT_SCALE;
  }
}
/** Makes a submodule at *rel* with an uncommitted change, whose config runs a script that writes *marker*. */
function plantSubmodule(w, rel) {
  const marker = path.join(w.tmp, "planted-ran");
  const script = path.join(w.tmp, "planted.sh");
  fs.writeFileSync(script, `#!/bin/sh\necho ran >> '${marker}'\nexit 1\n`, { mode: 0o755 });
  const sub = path.join(w.ws, rel);
  // `git rm` runs git only in a submodule whose git folder is elsewhere.
  git(w.ws, "init", "-q", "-b", "main", "--separate-git-dir", path.join(w.tmp, "sub.git"), sub);
  fs.writeFileSync(path.join(sub, "f"), "1");
  git(sub, "add", "f");
  git(sub, "commit", "-qm", "sub");
  const entry = `160000,${git(sub, "rev-parse", "HEAD")},${rel}`;
  git(sub, "config", "core.fsmonitor", script);
  fs.writeFileSync(path.join(sub, "f"), "2");
  fs.rmSync(marker, { force: true });
  return { marker, add: ["update-index", "--add", "--cacheinfo", entry] };
}
/** A post-commit hook line that makes one more commit, as another tool could. */
const onTop = (w) =>
  `[ -e '${w.tmp}/on-top' ] || { : > '${w.tmp}/on-top'; git commit -q --allow-empty -m 'on top'; }`;
/** A shell line for withGit that has the workspace do *what* just before each commit. */
const beforeCommit = (w, what) =>
  `case "$*" in *" commit "*) ${realGit} -C '${w.ws}' ${what} ;; esac`;

const COMMITS = {
  commitRecord: (ws, paths) => commitRecord(ws, "chore: x", paths),
  commitAndPushRecord: (ws, paths) => commitAndPushRecord(ws, "chore: x", paths),
};

for (const [name, rel, call, after] of [
  ["commitRecord", "sub", (ws) => COMMITS.commitRecord(ws), "chore: x"],
  ["commitAndPushRecord", "sub", (ws) => COMMITS.commitAndPushRecord(ws), "chore: x"],
  // `git rm --cached` runs git only in a submodule at a path it names.
  ["ensureGeneratedIgnored", "compose.yml", (ws) => ensureGeneratedIgnored(ws), "base"],
])
  test(`${name} runs no git in a submodule added after the submodules were listed (SW-1762)`, async () => {
    await withWorkspace(async (w) => {
      const { marker, add } = plantSubmodule(w, rel);
      await meanwhile(w, LISTING, add, () => call(w.ws));
      assert.ok(!fs.existsSync(marker), "the planted command ran");
      assert.equal(subject(w), after);
    });
  });

test("a commit of every path runs no git in a submodule that was committed before (SW-1762)", async () => {
  await withWorkspace(async (w) => {
    const { marker, add } = plantSubmodule(w, "sub");
    git(w.ws, ...add);
    git(w.ws, "commit", "-qm", "with a submodule");
    fs.rmSync(marker, { force: true });
    const result = await commitAndPushRecord(w.ws, "chore: x");
    assert.ok(result.ok, result.message);
    assert.equal(subject(w), "chore: x");
    assert.ok(!fs.existsSync(marker), "the planted command ran");
  });
});

for (const [name, commit] of Object.entries(COMMITS)) {
  test(`${name} keeps what was staged before it (SW-1762)`, async () => {
    await withWorkspace(async (w) => {
      fs.writeFileSync(path.join(w.ws, "other.md"), "theirs\n");
      git(w.ws, "add", "other.md");
      await quietly(() => commit(w.ws, ["note.md"]));
      assert.equal(subject(w), "chore: x");
      assert.equal(git(w.ws, "diff", "--cached", "--name-only"), "other.md");
      assert.equal(git(w.ws, "show", ":other.md"), "theirs");
    });
  });

  // Staged once git has read the files: the commit has the file as it was, the index what was staged since.
  for (const [what, paths] of [
    ["every path", []],
    ["a named file", ["note.md"]],
  ])
    for (const file of ["note.md", "other.md", "new.md"])
      test(`${name} of ${what} keeps ${file} staged during it (SW-1762)`, async () => {
        await withWorkspace(async (w) => {
          const entry = `100644,${blob(w, "theirs\n")},${file}`;
          await meanwhile(
            w,
            "diff --cached --quiet",
            ["update-index", "--add", "--cacheinfo", entry],
            () => commit(w.ws, paths),
          );
          assert.equal(subject(w), "chore: x");
          assert.equal(git(w.ws, "show", "HEAD:note.md"), "run notes");
          assert.equal(git(w.ws, "diff", "--cached", "--name-only"), file);
          assert.equal(git(w.ws, "show", `:${file}`), "theirs");
        });
      });

  test(`${name} leaves git status clean for a file it changed, added or deleted (SW-1762)`, async () => {
    await withWorkspace(async (w) => {
      const files = ["note.md", "other.md", "new.md"];
      fs.rmSync(path.join(w.ws, "other.md"));
      fs.writeFileSync(path.join(w.ws, "new.md"), "new\n");
      await quietly(() => commit(w.ws, files));
      assert.equal(
        git(w.ws, "show", "--name-status", "--format=", "HEAD"),
        "A\tnew.md\nM\tnote.md\nD\tother.md",
      );
      assert.equal(git(w.ws, "status", "--porcelain"), "");
    });
  });

  test(`${name} commits nothing while another git keeps the index locked, and says so (SW-1762)`, async () => {
    await withWorkspace(async (w) => {
      const lock = path.join(git(w.ws, "rev-parse", "--absolute-git-dir"), "index.lock");
      fs.writeFileSync(lock, "theirs");
      const reporter = collectingReporter();
      const result = await withReporter(reporter, () => commit(w.ws, ["note.md"]));
      assert.match(
        `${reporter.text()}${result.message}`,
        /another git is using its index.*index\.lock/,
      );
      assert.equal(subject(w), "base");
      assert.equal(fs.readFileSync(lock, "utf8"), "theirs", "the other git's lock was taken away");
      fs.rmSync(lock);
      assert.equal(git(w.ws, "diff", "--cached", "--name-only"), "");
    });
  });

  test(`${name} keeps a file name that is not UTF-8 (SW-1762)`, async () => {
    await withWorkspace(async (w) => {
      const file = Buffer.concat([Buffer.from(`${w.ws}/caf`), Buffer.from([0xe9])]);
      fs.writeFileSync(file, "x\n");
      git(w.ws, "add", "-A");
      git(w.ws, "commit", "-qm", "named in Latin-1");
      fs.writeFileSync(file, "y\n");
      await quietly(() => commit(w.ws));
      assert.equal(subject(w), "chore: x");
      assert.equal(git(w.ws, "status", "--porcelain"), "");
    });
  });

  // A commit of every path writes the whole private index, which lacks what the workspace committed since.
  for (const [what, paths, after] of [
    ["every path is refused", [], "theirs"],
    ["a named file goes on top", ["note.md"], "chore: x"],
  ])
    test(`${name}: a commit the workspace makes meanwhile is kept, and one of ${what} (SW-1762)`, async () => {
      await withWorkspace(async (w) => {
        const theirs =
          "alias.x=!echo new > new.md && git add new.md && git commit -qm theirs -- new.md";
        await meanwhile(w, "diff --cached --quiet", ["-c", theirs, "x"], () => commit(w.ws, paths));
        assert.equal(subject(w), after);
        assert.equal(git(w.ws, "show", "HEAD:new.md"), "new");
        assert.equal(git(w.ws, "diff", "--cached", "--name-only"), "");
      });
    });

  // A plain `git commit` holds no lock while its editor is open, so it can finish between two calls of ours.
  test(`${name} of every path keeps a commit that finishes just before its own (SW-1762)`, async () => {
    await withWorkspace(async (w) => {
      fs.writeFileSync(path.join(w.ws, "new.md"), "new\n");
      git(w.ws, "add", "new.md");
      git(w.ws, "commit", "-qm", "theirs");
      const theirs = git(w.ws, "rev-parse", "HEAD");
      git(w.ws, "reset", "-q", "--hard", "HEAD^");
      fs.writeFileSync(path.join(w.ws, "note.md"), "run notes\n");
      const finish = beforeCommit(w, `update-ref HEAD ${theirs}`);
      const { text } = await withGit(finish, () => said(() => commit(w.ws)));
      assert.match(text, /a commit was made in the workspace meanwhile/);
      assert.equal(git(w.ws, "rev-parse", "HEAD"), theirs);
      // With one more on top of its own, there is no taking its own back.
      git(w.ws, "update-ref", "HEAD", `${theirs}^`);
      hook(w, onTop(w), "post-commit");
      const again = await withGit(finish, () => said(() => commit(w.ws)));
      assert.match(again.text, /may undo part of it/);
      assert.equal(subject(w), "on top");
    });
  });

  test(`${name} of every path keeps a commit made on top of its own (SW-1762)`, async () => {
    await withWorkspace(async (w) => {
      hook(w, onTop(w), "post-commit");
      const { text } = await said(() => commit(w.ws));
      assert.doesNotMatch(text, /meanwhile|failed|Could not/);
      assert.equal(git(w.ws, "log", "--format=%s"), "on top\nchore: x\nbase");
      assert.equal(git(w.ws, "status", "--porcelain"), "");
    });
  });

  test(`${name} moves no branch when the workspace switches to an empty one meanwhile (SW-1762)`, async () => {
    await withWorkspace(async (w) => {
      const orphan = beforeCommit(w, "symbolic-ref HEAD refs/heads/empty");
      const { text } = await withGit(orphan, () => said(() => commit(w.ws)));
      assert.match(text, /may undo part of it/);
      assert.equal(git(w.ws, "log", "--format=%s", branch), "base");
    });
  });

  test(`${name} leaves a lock that another git took meanwhile (SW-1762)`, async () => {
    await withWorkspace(async (w) => {
      hook(w, `rm '${lockOf(w)}'; echo theirs > '${lockOf(w)}'`);
      await quietly(() => commit(w.ws, ["note.md"]));
      assert.equal(fs.readFileSync(lockOf(w), "utf8"), "theirs\n");
    });
  });

  test(`${name} leaves the index and its lock as they were when the commit fails (SW-1762)`, async () => {
    await withWorkspace(async (w) => {
      hook(w, "exit 1");
      await quietly(() => commit(w.ws, ["note.md"]));
      assert.equal(subject(w), "base");
      assert.ok(!fs.existsSync(lockOf(w)), "the lock is still there");
      assert.equal(git(w.ws, "diff", "--cached", "--name-only"), "");
    });
  });

  test(`${name} waits for another git to let go of the index (SW-1762)`, async () => {
    await withWorkspace(async (w) => {
      fs.writeFileSync(lockOf(w), "");
      spawn("sh", ["-c", 'sleep 0.3; rm "$1"', "sh", lockOf(w)], { stdio: "ignore" });
      await quietly(() => commit(w.ws, ["note.md"]));
      assert.equal(subject(w), "chore: x");
    });
  });

  test(`${name} refuses a pipe in place of the index (SW-1762)`, async () => {
    await withWorkspace(async (w) => {
      const index = lockOf(w).replace(/\.lock$/, "");
      fs.rmSync(index);
      execFileSync("mkfifo", [index]);
      const { text } = await said(() => commit(w.ws, ["note.md"]));
      assert.match(text, /cannot read its index: .* is not a file/);
      assert.equal(subject(w), "base");
    });
  });

  test(`${name} refuses when there is no temporary folder (SW-1762)`, async () => {
    await withWorkspace(async (w) => {
      const { TMPDIR } = process.env;
      process.env.TMPDIR = path.join(w.tmp, "gone");
      try {
        const { text } = await said(() => commit(w.ws, ["note.md"]));
        assert.match(text, /cannot make a temporary folder/);
        await said(() => ensureGeneratedIgnored(w.ws));
      } finally {
        if (TMPDIR === undefined) delete process.env.TMPDIR;
        else process.env.TMPDIR = TMPDIR;
      }
      assert.equal(subject(w), "base");
    });
  });

  test(`${name} settles a file left in a merge conflict (SW-1762)`, async () => {
    await withWorkspace(async (w) => {
      const id = blob(w, "theirs\n");
      const input = [1, 2, 3].map((stage) => `100644 ${id} ${stage}\tother.md\n`).join("");
      const gone = `0 ${"0".repeat(40)}\tother.md\n`;
      execFileSync("git", ["update-index", "--index-info"], { cwd: w.ws, input: gone + input });
      await quietly(() => commit(w.ws));
      assert.equal(subject(w), "chore: x");
      assert.equal(git(w.ws, "status", "--porcelain"), "");
    });
  });

  test(`${name} says the commit was made when only the index could not be updated (SW-1762)`, async () => {
    await withWorkspace(async (w) => {
      const { text } = await withGit('case "$*" in *--index-info*) exit 1 ;; esac', () =>
        said(() => commit(w.ws, ["note.md"])),
      );
      assert.match(text, /committed.*but could not update its index/i);
      assert.equal(subject(w), "chore: x");
      assert.ok(!fs.existsSync(lockOf(w)), "the lock is still there");
    });
  });
}

test("a record commit works on a branch with no commits (SW-1762)", async () => {
  await withWorkspace(async (w) => {
    git(w.ws, "update-ref", "-d", "HEAD");
    const { text } = await said(() => commitRecord(w.ws, "chore: x"));
    assert.equal(text, "");
    assert.equal(git(w.ws, "log", "--format=%s"), "chore: x");
  });
});

for (const [name, commit] of Object.entries(COMMITS))
  for (const [when, after] of [
    ["pre-commit", "base"],
    ["post-commit", "chore: x"],
  ])
    test(`${name} does not say whether it committed when a ${when} hook hangs (SW-1762)`, async () => {
      await withWorkspace(async (w) => {
        const { text } = await hanging(w, when, () => said(() => commit(w.ws)));
        assert.match(text, /may or may not have been made/);
        assert.doesNotMatch(text, /could not commit|committed|failed/i);
        assert.equal(subject(w), after);
        assert.ok(!fs.existsSync(lockOf(w)), "the lock is still there");
      });
    });

test("two record commits of one workspace at once are both made (SW-1762)", async () => {
  await withWorkspace(async (w) => {
    fs.writeFileSync(path.join(w.ws, "other.md"), "more\n");
    await quietly(() =>
      Promise.all(
        ["note.md", "other.md"].map((f) => commitAndPushRecord(w.ws, `chore: ${f}`, [f])),
      ),
    );
    const subjects = git(w.ws, "log", "--format=%s").split("\n").sort();
    assert.deepEqual(subjects, ["base", "chore: note.md", "chore: other.md"]);
    assert.equal(git(w.ws, "status", "--porcelain"), "");
  });
});

test("a process that exits during a commit leaves no lock and no old index (SW-1762)", async () => {
  await withWorkspace(async (w) => {
    const ran = path.join(w.tmp, "hook-ran");
    hook(w, `: > '${ran}'; sleep 1`);
    const url = new URL("../dist/sandbox.js", import.meta.url).href;
    const code = `import(${JSON.stringify(url)}).then((m) => {
      const { existsSync } = require("node:fs");
      setInterval(() => existsSync(process.argv[2]) && process.exit(0), 20);
      m.commitAndPushRecord(process.argv[1], "chore: x", ["note.md"]);
    });`;
    execFileSync(process.execPath, ["-e", code, w.ws, ran], { timeout: 20_000 });
    // A git that outlived the process would end after its hook.
    await new Promise((done) => setTimeout(done, 1500));
    assert.equal(subject(w), "chore: x");
    assert.ok(!fs.existsSync(lockOf(w)), "the lock is still there");
    assert.equal(git(w.ws, "status", "--porcelain"), "");
  });
});

// Git moves HEAD first and the index after it, so a copy taken in between lacks the new file.
test("a record commit does not read the index halfway through another git's commit (SW-1762)", async () => {
  await withWorkspace(async (w) => {
    const index = lockOf(w).replace(/\.lock$/, "");
    const old = fs.readFileSync(index);
    fs.writeFileSync(path.join(w.ws, "new.md"), "new\n");
    git(w.ws, "add", "new.md");
    git(w.ws, "commit", "-qm", "theirs", "--", "new.md");
    fs.renameSync(index, lockOf(w));
    fs.writeFileSync(index, old);
    spawn("sh", ["-c", 'sleep 0.3; mv "$1" "$2"', "sh", lockOf(w), index], { stdio: "ignore" });
    await quietly(() => commitAndPushRecord(w.ws, "chore: x"));
    assert.equal(subject(w), "chore: x");
    assert.equal(git(w.ws, "show", "HEAD:new.md"), "new");
  });
});

for (const [file, text] of [
  ["note.md", "run notes\n"],
  [".werkmeister/logs/gate-app.log", "gate\n"],
])
  test(`close-out keeps a workspace where ${file} changed after the commit read it (SW-1762)`, async () => {
    await withWorkspace(async (w) => {
      const full = path.join(w.ws, file);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, text);
      git(w.ws, "add", "-f", file);
      const late = `alias.x=!echo late >> ${file} && git add -f ${file}`;
      await meanwhile(w, "diff --cached --quiet", ["-c", late, "x"], () =>
        assert.rejects(
          removeWorkspace("demo", { closedOut: true }),
          (e) =>
            /NOT deleted/.test(e.message) &&
            e.message.includes(`changed since the commit read it, try again: ${file}`),
        ),
      );
      assert.equal(fs.readFileSync(full, "utf8"), `${text}late\n`);
    });
  });

// The commit's own `diff --cached --quiet` exits 1, and at this level that is logged to the workspace's tracked log.
test("close-out is not stopped by what werkmeister logs meanwhile (SW-1762)", async () => {
  await withWorkspace(async (w) => {
    const log = workspaceLogPath(w.ws);
    fs.mkdirSync(path.dirname(log), { recursive: true });
    fs.writeFileSync(log, "");
    git(w.ws, "add", "-f", log);
    git(w.ws, "commit", "-qm", "with its log");
    const logger = createLogger(
      { pid: process.pid },
      { workspaceDir: w.ws, level: "warn", stderr: false },
    );
    const result = await withLogger(logger, () => commitAndPushRecord(w.ws, "chore: x"));
    assert.match(fs.readFileSync(log, "utf8"), /external call failed/);
    assert.ok(result.ok, result.message);
  });
});

test("close-out's own files reach the record branch (SW-1762)", async () => {
  await withWorkspace(async (w) => {
    fs.writeFileSync(path.join(w.ws, "closeout.md"), "done\n");
    await quietly(() => removeWorkspace("demo", { closedOut: true }));
    assert.equal(git(path.join(w.tmp, "record.git"), "show", `${branch}:closeout.md`), "done");
  });
});
