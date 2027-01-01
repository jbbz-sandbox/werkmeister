// SW-1731: a record commit runs git on the host in the workspace folder, whose `.git` an agent or a container can
// replace. It must run no git there unless that `.git` is the workspace's own worktree of the record repo.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fsModule, * as fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { defaultDeps } from "../dist/pr_lifecycle.js";
import { recordGit, recordIndex } from "../dist/record_git.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { commitAndPush, commitAndPushRecord, removeWorkspace } from "../dist/sandbox.js";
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
const user = os.userInfo().username;

/** Two workspaces, `demo` and `other`, as `workspace new` makes them; `demo` also holds a code worktree. */
async function withWorkspaces(fn) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "record-git-")));
  const clone = (name) => {
    const origin = path.join(tmp, `${name}.git`);
    const src = path.join(tmp, "repos", name);
    git(tmp, "init", "-q", "--bare", "-b", "main", origin);
    git(tmp, "clone", "-q", origin, src);
    fs.writeFileSync(path.join(src, "note.md"), "base\n");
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
    const other = path.join(tmp, "ws", "other");
    const code = path.join(ws, "code", "app");
    git(record, "worktree", "add", "-q", "-b", `${user}/demo`, ws, "origin/main");
    git(record, "worktree", "add", "-q", "-b", `${user}/other`, other, "origin/main");
    git(app, "worktree", "add", "-q", "-b", `${user}/demo`, code, "origin/main");
    fs.writeFileSync(path.join(ws, "note.md"), "run notes\n");
    const marker = path.join(tmp, "planted-ran");
    const script = path.join(tmp, "planted.sh");
    fs.writeFileSync(script, `#!/bin/sh\necho ran >> '${marker}'\nexit 1\n`, { mode: 0o755 });
    const refs = () =>
      [record, app, path.join(tmp, "record.git"), path.join(tmp, "app.git")]
        .map((d) => git(d, "for-each-ref", "--format=%(refname) %(objectname)"))
        .join("\n");
    await withSandboxHome(() => fn({ tmp, ws, other, code, record, script, marker, refs }), {
      config: `paths:\n  workspaces_root: ${path.join(tmp, "ws")}\n  repos_root: ${path.join(tmp, "repos")}\n`,
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const plainRepo = (at, w) => {
  git(at, "init", "-q", "-b", `${user}/demo`);
  git(at, "config", "core.fsmonitor", w.script);
};
/** Each replaces demo's `.git`. */
const SWAPS = {
  "another workspace's": (w) =>
    fs.copyFileSync(path.join(w.other, ".git"), path.join(w.ws, ".git")),
  // Git names its own worktrees this way too, when a name is taken: only the branch tells them apart.
  "a workspace's named after it plus a digit": (w) => {
    const alike = path.join(w.tmp, "ws", "demo1");
    git(w.record, "worktree", "add", "-q", "-b", `${user}/demo1`, alike, "origin/main");
    fs.copyFileSync(path.join(alike, ".git"), path.join(w.ws, ".git"));
  },
  "a plain repo": (w) => {
    fs.rmSync(path.join(w.ws, ".git"));
    plainRepo(w.ws, w);
  },
  "a link that leads nowhere": (w) => {
    fs.rmSync(path.join(w.ws, ".git"));
    fs.symlinkSync(path.join(w.tmp, "gone"), path.join(w.ws, ".git"));
  },
  // A read of it waits for a writer, who can swap the folder meanwhile. This one sends the real content.
  "a pipe": (w) => {
    const dotGit = path.join(w.ws, ".git");
    const text = fs.readFileSync(dotGit, "utf8");
    fs.rmSync(dotGit);
    execFileSync("mkfifo", [dotGit]);
    // Answers every read, so code that does read it fails the test instead of hanging it.
    const loop = 'while [ -p "$2" ]; do printf %s "$1" > "$2"; sleep 0.1; done';
    spawn("timeout", ["20", "sh", "-c", loop, "sh", text, dotGit], { stdio: "ignore" }).unref();
  },
  // On a branch of the same name, so the branch alone doesn't tell them apart.
  "its own code worktree's": (w) =>
    fs.copyFileSync(path.join(w.code, ".git"), path.join(w.ws, ".git")),
  "a worktree of a repo outside the repos root": (w) => {
    const evil = path.join(w.tmp, "evil");
    fs.mkdirSync(evil);
    git(evil, "init", "-q", "-b", "main");
    git(evil, "commit", "-q", "--allow-empty", "-m", "x");
    git(evil, "worktree", "add", "-q", "-b", `${user}/demo`, path.join(w.tmp, "e", "demo"));
    git(evil, "config", "core.fsmonitor", w.script);
    fs.copyFileSync(path.join(w.tmp, "e", "demo", ".git"), path.join(w.ws, ".git"));
  },
};
const collect = async (fn) => {
  const reporter = collectingReporter();
  const value = await withReporter(reporter, fn);
  return { value, text: reporter.text() };
};
/** Each shared helper's way in; returns what it told the person. */
const HELPERS = {
  "commitRecord (init, up, migrate)": async (w) => {
    const { value, text } = await collect(() => commitRecord(w.ws, "chore: x", ["note.md"]));
    assert.equal(value, false);
    return text;
  },
  "the pr commands' record commit": async (w) => {
    const { value } = await collect(() =>
      defaultDeps().commitRecord(w.ws, "chore: x", ["note.md"]),
    );
    assert.equal(value.ok, false);
    return value.message;
  },
  "close-out": async (w) => {
    const e = await collect(() => removeWorkspace("demo", { closedOut: true })).then(
      () => assert.fail("closed out"),
      (err) => err,
    );
    assert.ok(fs.existsSync(path.join(w.ws, "note.md")), "the workspace is still there");
    return e.message;
  },
};

for (const [helper, commit] of Object.entries(HELPERS))
  for (const [what, swap] of Object.entries(SWAPS))
    test(`${helper} runs no git when .git is ${what} (SW-1731)`, async () => {
      await withWorkspaces(async (w) => {
        swap(w);
        fs.rmSync(w.marker, { force: true });
        const before = w.refs();
        // Read before the message: a red run should say what git did.
        const said = await commit(w).catch((e) => e);
        assert.ok(!fs.existsSync(w.marker), "the planted command ran");
        assert.equal(w.refs(), before, "a branch moved");
        if (said instanceof Error) throw said;
        assert.match(said, /demo.*\.git is not this workspace's own/s);
      });
    });

for (const [helper, commit] of Object.entries(HELPERS))
  test(`${helper} runs no git when git would also read config.worktree (SW-1731)`, async () => {
    await withWorkspaces(async (w) => {
      const gitdir = git(w.ws, "rev-parse", "--absolute-git-dir");
      git(w.record, "config", "extensions.worktreeConfig", "true");
      fs.writeFileSync(path.join(gitdir, "config.worktree"), `[core]\n\tfsmonitor = ${w.script}\n`);
      const said = await commit(w).catch((e) => e);
      assert.ok(!fs.existsSync(w.marker), "the planted command ran");
      if (said instanceof Error) throw said;
      assert.match(said, /sets extensions\.worktreeConfig.*config --unset/s);
    });
  });

for (const what of ["another workspace's", "a plain repo"])
  test(`a .git swapped for ${what} after the check changes nothing: the record is still committed (SW-1731)`, async () => {
    await withWorkspaces(async (w) => {
      const record = recordIndex(w.ws);
      const others = () => git(w.record, "rev-parse", `${user}/other`);
      const before = others();
      SWAPS[what](w);
      fs.rmSync(w.marker, { force: true });
      const r = await commitAndPush(w.ws, "chore: x", ["note.md"], { record });
      record.close();
      assert.ok(!fs.existsSync(w.marker), "the planted command ran");
      assert.equal(others(), before, "the other workspace's branch moved");
      assert.equal(r.ok, true, r.message);
      assert.equal(git(w.record, "log", "-1", "--format=%s", `${user}/demo`), "chore: x");
    });
  });

test("a record with an index listing over 1 MiB still commits and closes out (SW-1731)", async () => {
  await withWorkspaces(async (w) => {
    const blob = git(w.ws, "rev-parse", "HEAD:note.md");
    const entry = (_, i) => `100644 ${blob}\tbuild/${"x".repeat(60)}${i}\n`;
    const input = Array.from({ length: 12_000 }, entry).join("");
    execFileSync("git", ["update-index", "--add", "--index-info"], { cwd: w.ws, input });
    git(w.ws, "commit", "-qm", "a build output");
    const { value, text } = await collect(() => commitRecord(w.ws, "chore: x", ["note.md"]));
    assert.equal(value, true, text);
    await collect(() => removeWorkspace("demo", { closedOut: true }));
    assert.ok(!fs.existsSync(w.ws), "closed out");
  });
});

test("a git that can't run is a refusal with the reason, not a crash (SW-1731)", async () => {
  await withWorkspaces(async (w) => {
    const { PATH } = process.env;
    try {
      process.env.PATH = path.join(w.tmp, "nothing-here");
      assert.match(recordGit(w.ws).why, /cannot read its hooks path: .*git/);
    } finally {
      process.env.PATH = PATH;
    }
  });
});

test("a workspace whose worktree git numbered, as its name was taken, still commits (SW-1731)", async () => {
  await withWorkspaces(async (w) => {
    const ws = path.join(w.tmp, "ws", "fresh");
    git(w.record, "worktree", "add", "-q", "-b", "taken", path.join(w.tmp, "x", "fresh"));
    git(w.record, "worktree", "add", "-q", "-b", `${user}/fresh`, ws, "origin/main");
    assert.match(git(ws, "rev-parse", "--absolute-git-dir"), /\/fresh1$/);
    fs.writeFileSync(path.join(ws, "note.md"), "mine\n");
    const { value, text } = await collect(() => commitRecord(ws, "chore: x", ["note.md"]));
    assert.equal(value, true, text);
  });
});

test("a worktree of the repo that holds the repos root is not under it (SW-1731)", async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "record-git-above-")));
  try {
    const above = path.join(tmp, "above");
    const ws = path.join(tmp, "ws", "demo");
    fs.mkdirSync(path.join(above, "repos"), { recursive: true });
    git(above, "init", "-q", "-b", "main");
    git(above, "commit", "-q", "--allow-empty", "-m", "x");
    git(above, "worktree", "add", "-q", "-b", `${user}/demo`, ws);
    await withSandboxHome(
      () => assert.match(recordGit(ws).why ?? "accepted", /not a worktree of a repo under/),
      {
        config: `paths:\n  workspaces_root: ${path.join(tmp, "ws")}\n  repos_root: ${path.join(above, "repos")}\n`,
      },
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("a folder inside a workspace that poses as another one commits nothing (SW-1731)", async () => {
  await withWorkspaces(async (w) => {
    const posing = path.join(w.ws, "x", "other");
    fs.mkdirSync(posing, { recursive: true });
    fs.copyFileSync(path.join(w.other, ".git"), path.join(posing, ".git"));
    fs.writeFileSync(path.join(posing, "note.md"), "theirs\n");
    const before = w.refs();
    const { value, text } = await collect(() => commitRecord(posing, "chore: x", ["note.md"]));
    assert.equal(w.refs(), before, "a branch moved");
    assert.equal(value, false);
    assert.match(text, /is not a workspace directly in/);
  });
});

test("ignoring the generated files runs no git in a swapped .git either (SW-1731)", async () => {
  await withWorkspaces(async (w) => {
    SWAPS["a plain repo"](w);
    git(w.ws, "add", "note.md");
    fs.rmSync(w.marker, { force: true });
    await collect(() => ensureGeneratedIgnored(w.ws));
    assert.match(fs.readFileSync(path.join(w.ws, ".gitignore"), "utf8"), /^\/\.env$/m);
    assert.ok(!fs.existsSync(w.marker), "the planted command ran");
  });
});

test("a folder committed as a submodule can't run its own git config in a record commit (SW-1731)", async () => {
  await withWorkspaces(async (w) => {
    const sub = path.join(w.ws, "sub");
    fs.mkdirSync(sub);
    git(sub, "init", "-q", "-b", "main");
    fs.writeFileSync(path.join(sub, "f"), "1");
    git(sub, "add", "f");
    git(sub, "commit", "-qm", "sub");
    git(w.ws, "add", "sub");
    git(w.ws, "commit", "-qm", "adds sub");
    git(sub, "config", "core.fsmonitor", w.script);
    fs.writeFileSync(path.join(sub, "f"), "2");
    fs.rmSync(w.marker, { force: true });
    await collect(() => commitRecord(w.ws, "chore: x"));
    fs.writeFileSync(path.join(w.ws, "note.md"), "more\n");
    await collect(() => defaultDeps().commitRecord(w.ws, "chore: y", ["note.md"]));
    assert.equal(git(w.ws, "log", "-1", "--format=%s"), "chore: y");
    assert.ok(!fs.existsSync(w.marker), "the planted command ran");
  });
});

/** Runs *then* once, right after the first call of fs's *name* that *when* accepts: a swap in the middle of the check. */
const swapAfter = (t, name, when, then) => {
  const real = fsModule[name];
  let done = false;
  t.mock.method(fsModule, name, (...args) => {
    const value = real(...args);
    if (!done && when(args[0])) {
      done = true;
      then();
    }
    return value;
  });
  syncBuiltinESMExports();
  return () => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    assert.ok(done, `fs.${name} was not called`);
  };
};

test("a .git that appears after the check found none runs no git (SW-1731)", async (t) => {
  await withWorkspaces(async (w) => {
    const dotGit = path.join(w.ws, ".git");
    fs.rmSync(dotGit);
    const restore = swapAfter(
      t,
      "lstatSync",
      (p) => p === dotGit,
      () => plainRepo(w.ws, w),
    );
    const { value } = await collect(() => commitAndPushRecord(w.ws, "chore: x", ["note.md"]));
    restore();
    assert.ok(!fs.existsSync(w.marker), "the planted command ran");
    assert.equal(value.ok, false);
    assert.match(value.message, /no git repository/);
  });
});

test("a workspace can't pose as the repo it is a worktree of (SW-1731)", async (t) => {
  await withWorkspaces(async (w) => {
    // Workspaces and repos share a root, as they do by default.
    const root = path.join(w.tmp, "ws");
    const config = `paths:\n  workspaces_root: ${root}\n  repos_root: ${root}\n`;
    const dotGit = path.join(w.ws, ".git");
    const evil = path.join(w.ws, "evil");
    git(w.ws, "init", "-q", "-b", "main", evil);
    git(evil, "commit", "-q", "--allow-empty", "-m", "x");
    git(evil, "worktree", "add", "-q", "-b", `${user}/demo`, path.join(w.tmp, "z", "demo"));
    fs.writeFileSync(dotGit, `gitdir: ${dotGit}/worktrees/demo\n`);
    await withSandboxHome(
      () => {
        const restore = swapAfter(
          t,
          "readFileSync",
          (p) => p === dotGit || typeof p === "number",
          () => {
            fs.rmSync(dotGit);
            fs.renameSync(path.join(evil, ".git"), dotGit);
          },
        );
        const got = recordGit(w.ws);
        restore();
        assert.match(got.why ?? "accepted", /a worktree of a repo that holds it/);
      },
      { config },
    );
  });
});

/** A repo committed as a submodule at *rel*, its git folder beside it, whose config runs the planted command. */
const submodule = (w, rel) => {
  const sub = path.join(w.ws, rel);
  fs.mkdirSync(sub, { recursive: true });
  git(sub, "init", "-q", "-b", "main", "--separate-git-dir", path.join(w.ws, ".sub"));
  fs.writeFileSync(path.join(sub, "f"), "1");
  git(sub, "add", "f");
  git(sub, "commit", "-qm", "sub");
  git(w.ws, "add", "-f", rel);
  git(w.ws, "commit", "-qm", "adds sub", "--", rel);
  git(sub, "config", "core.fsmonitor", w.script);
  fs.writeFileSync(path.join(sub, "f"), "2");
  fs.rmSync(w.marker, { force: true });
};

test("untracking the generated files runs no git in a submodule at one of them (SW-1731)", async () => {
  for (const rel of ["compose.yml", ".werkmeister/sessions"])
    await withWorkspaces(async (w) => {
      submodule(w, rel);
      await collect(() => ensureGeneratedIgnored(w.ws));
      assert.ok(!fs.existsSync(w.marker), `the planted command ran for ${rel}`);
    });
});

test("a submodule whose path is not UTF-8 is a refusal: it can't be skipped by name (SW-1731)", async () => {
  await withWorkspaces(async (w) => {
    const sha = git(w.ws, "rev-parse", "HEAD");
    const input = Buffer.concat([Buffer.from(`160000 ${sha}\tsub`), Buffer.from([0xff, 0x0a])]);
    execFileSync("git", ["update-index", "--add", "--index-info"], { cwd: w.ws, input });
    assert.match(recordIndex(w.ws).why ?? "accepted", /submodule.*not UTF-8/);
  });
});

test("a record commit that turns out empty runs no git in a submodule (SW-1731)", async () => {
  for (const [name, commit] of Object.entries({ commitRecord, commitAndPushRecord }))
    await withWorkspaces(async (w) => {
      submodule(w, "sub");
      // Staged, then put back on disk behind git's back: the commit finds no change and prints a status.
      git(w.ws, "add", "note.md");
      git(w.ws, "update-index", "--assume-unchanged", "note.md");
      fs.writeFileSync(path.join(w.ws, "note.md"), "base\n");
      fs.rmSync(w.marker, { force: true });
      await collect(() => commit(w.ws, "chore: x", ["note.md"]));
      assert.ok(!fs.existsSync(w.marker), `the planted command ran through ${name}`);
    });
});

test("pushing the record runs no git in a submodule, whatever the owner's config says (SW-1731)", async () => {
  await withWorkspaces(async (w) => {
    submodule(w, "sub");
    const sub = path.join(w.ws, "sub");
    // Git looks for this commit in the submodule, and a partial clone fetches what it lacks with its own command.
    const entry = "160000,1234567890123456789012345678901234567890,sub";
    git(w.ws, "update-index", "--cacheinfo", entry);
    fs.writeFileSync(
      path.join(w.ws, ".gitmodules"),
      '[submodule "sub"]\n\tpath = sub\n\turl = x\n',
    );
    git(w.ws, "add", ".gitmodules");
    git(w.ws, "commit", "-qm", "moves sub");
    for (const [key, value] of [
      ["core.repositoryformatversion", "1"],
      ["extensions.partialClone", "origin"],
      ["remote.origin.promisor", "true"],
      ["remote.origin.url", "ssh://x/y"],
      ["core.sshCommand", w.script],
    ])
      git(sub, "config", key, value);
    git(w.record, "config", "push.recurseSubmodules", "check");
    fs.rmSync(w.marker, { force: true });
    const { value } = await collect(() => commitAndPushRecord(w.ws, "chore: x", ["note.md"]));
    assert.ok(!fs.existsSync(w.marker), "the planted command ran");
    assert.equal(value.ok, true, value.message);
  });
});

test("a code worktree's push still stops for an unpushed submodule commit when the owner asks for that (SW-1731)", async () => {
  await withWorkspaces(async (w) => {
    const origin = path.join(w.tmp, "sub.git");
    const sub = path.join(w.code, "sub");
    git(w.tmp, "init", "-q", "--bare", "-b", "main", origin);
    git(w.tmp, "clone", "-q", origin, sub);
    // Git checks only a submodule that has a remote branch.
    git(sub, "commit", "-q", "--allow-empty", "-m", "pushed");
    git(sub, "push", "-q", "origin", "HEAD:main");
    git(sub, "commit", "-q", "--allow-empty", "-m", "only here");
    fs.writeFileSync(
      path.join(w.code, ".gitmodules"),
      `[submodule "sub"]\n\tpath = sub\n\turl = ${origin}\n`,
    );
    git(w.code, "add", "sub", ".gitmodules");
    git(w.code, "commit", "-qm", "adds sub");
    git(w.code, "config", "push.recurseSubmodules", "check");
    const r = await commitAndPush(w.code);
    assert.equal(r.ok, false, r.message);
    assert.match(r.message, /push failed/);
  });
});

test("a pipe with no writer is refused at once, not waited on (SW-1731)", async () => {
  await withWorkspaces(async (w) => {
    fs.rmSync(path.join(w.ws, ".git"));
    execFileSync("mkfifo", [path.join(w.ws, ".git")]);
    // In a child: a read that waits would block this process past any timeout of its own.
    const code = `import(${JSON.stringify(new URL("../dist/record_git.js", import.meta.url).href)}).then((m) => console.log(JSON.stringify(m.worktreeGitdir(process.argv[1]))))`;
    const out = execFileSync(process.execPath, ["-e", code, w.ws], { timeout: 20_000 });
    assert.ok(JSON.parse(out).why);
  });
});

test("hooks loaded from inside the workspace are a refusal, the repo's own still run (SW-1731)", async () => {
  await withWorkspaces(async (w) => {
    const commit = () => collect(() => commitRecord(w.ws, "chore: x", ["note.md"]));
    const planted = path.join(w.ws, ".githooks");
    fs.mkdirSync(planted);
    fs.copyFileSync(w.script, path.join(planted, "pre-commit"));
    const link = path.join(w.tmp, "link");
    fs.symlinkSync(planted, link);
    for (const hooks of [".githooks", planted, link, path.join(w.ws, "not-there-yet")]) {
      git(w.record, "config", "core.hooksPath", hooks);
      const { value, text } = await commit();
      assert.ok(!fs.existsSync(w.marker), `the planted hook ran from ${hooks}`);
      assert.equal(value, false);
      assert.match(text, /core\.hooksPath/);
    }
    git(w.record, "config", "--unset", "core.hooksPath");
    fs.mkdirSync(path.join(w.record, ".git", "hooks"), { recursive: true });
    fs.copyFileSync(w.script, path.join(w.record, ".git", "hooks", "pre-commit"));
    await commit();
    assert.ok(fs.existsSync(w.marker), "the repo's own hook did not run");
  });
});

test("a workspace's own .git still commits and pushes its record (SW-1731)", async () => {
  await withWorkspaces(async (w) => {
    const { value } = await collect(() => commitRecord(w.ws, "chore: first", ["note.md"]));
    assert.equal(value, true);
    fs.writeFileSync(path.join(w.ws, "note.md"), "again\n");
    const { value: pushed } = await collect(() =>
      defaultDeps().commitRecord(w.ws, "chore: second", ["note.md"]),
    );
    assert.equal(pushed.ok, true, pushed.message);
    const on = (ref) => git(path.join(w.tmp, "record.git"), "log", "--format=%s", ref);
    assert.equal(on(`${user}/demo`), "chore: second\nchore: first\nbase");
  });
});
