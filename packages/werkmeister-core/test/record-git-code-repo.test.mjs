// SW-1764: a workspace named like one of its code repos. That repo's worktree has the workspace's name and branch,
// so its `.git`, copied over the workspace's, must still not pass as the record.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { collectingReporter, withReporter } from "../dist/reporter.js";
import { commitAndPushRecord, removeWorkspace } from "../dist/sandbox.js";
import { commitRecord } from "../dist/worktrees.js";
import { withSandboxHome } from "./fixtures.mjs";

Object.assign(process.env, {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
});
const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

/**
 * Workspace *name*, a worktree of the record repo *record*, holding a code worktree of repo `app`, with
 * *configured* as `overrides.workspace_repo`.
 */
async function withWorkspace(
  { name = "app", record = "records", configured = "o/records", taken = false },
  fn,
) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "record-code-")));
  const branch = `${os.userInfo().username}/${name}`;
  const ws = path.join(tmp, "ws", name);
  const code = path.join(ws, "code", "app");
  const repos = [record, "app"].map((repo) => path.join(tmp, "repos", repo));
  try {
    for (const src of repos) {
      const origin = path.join(tmp, `${path.basename(src)}.git`);
      git(tmp, "init", "-q", "--bare", "-b", "main", origin);
      git(tmp, "clone", "-q", origin, src);
      fs.writeFileSync(path.join(src, "note.md"), "base\n");
      fs.writeFileSync(path.join(src, ".gitignore"), "/code/\n");
      git(src, "add", "-A");
      git(src, "commit", "-qm", "base");
      git(src, "push", "-q", "origin", "HEAD:main");
    }
    git(repos[0], "worktree", "add", "-q", "-b", branch, ws, "origin/main");
    // Another workspace's worktree of the repo takes the plain name, so git numbers this one.
    if (taken) git(repos[1], "worktree", "add", "-q", "-b", "x", path.join(tmp, "other", "app"));
    git(repos[1], "worktree", "add", "-q", "-b", branch, code, "origin/main");
    fs.writeFileSync(path.join(ws, "note.md"), "run notes\n");
    const refs = () =>
      [...repos, ...repos.map((src) => path.join(tmp, `${path.basename(src)}.git`))]
        .map((d) => git(d, "for-each-ref", "--format=%(refname) %(objectname)"))
        .join("\n");
    const onOrigin = () =>
      git(path.join(tmp, `${record}.git`), "log", "--format=%s", branch).split("\n");
    await withSandboxHome(() => fn({ name, ws, code, refs, onOrigin }), {
      config: `paths:\n  workspaces_root: ${tmp}/ws\n  repos_root: ${tmp}/repos\noverrides:\n  workspace_repo: ${configured}\n`,
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Each way a record is committed; resolves to why it was refused, or null. */
const COMMITS = {
  "a record commit": async (w) => {
    const reporter = collectingReporter();
    const made = await withReporter(reporter, () => commitRecord(w.ws, "chore: x", ["note.md"]));
    return made ? null : reporter.text();
  },
  "a pushed record commit": async (w) => {
    const r = await withReporter(collectingReporter(), () =>
      commitAndPushRecord(w.ws, "chore: x", ["note.md"]),
    );
    return r.ok ? null : r.message;
  },
  "close-out": (w) =>
    withReporter(collectingReporter(), () => removeWorkspace(w.name, { closedOut: true })).then(
      () => null,
      (e) => e.message,
    ),
};

for (const [what, commit] of Object.entries(COMMITS))
  for (const taken of [false, true])
    test(`${what} is refused when .git is the code worktree's${taken ? ", numbered by git" : ""} (SW-1764)`, async () => {
      await withWorkspace({ taken }, async (w) => {
        assert.match(
          git(w.code, "rev-parse", "--absolute-git-dir"),
          taken ? /\/app1$/ : /\/worktrees\/app$/,
        );
        fs.copyFileSync(path.join(w.code, ".git"), path.join(w.ws, ".git"));
        const before = w.refs();
        const why = await commit(w);
        assert.equal(w.refs(), before, "a branch moved");
        assert.match(why ?? "accepted", /\.git is not this workspace's own/);
        assert.ok(fs.existsSync(path.join(w.ws, "note.md")), "the workspace is still there");
      });
    });

const OWN = {
  "a workspace named like its code repo": {},
  // Made before overrides.workspace_repo changed: it belongs to the repo it was made from.
  "a workspace of an earlier record repo": { record: "old-records", configured: "o/new-records" },
  "a workspace named like the record repo": { name: "records" },
};
for (const [what, setup] of Object.entries(OWN))
  test(`${what} commits and closes out with its own .git (SW-1764)`, async () => {
    await withWorkspace(setup, async (w) => {
      assert.equal(await COMMITS["a record commit"](w), null);
      assert.equal(await COMMITS["close-out"](w), null);
      assert.ok(!fs.existsSync(w.ws), "closed out");
      assert.deepEqual(w.onOrigin(), ["chore: x", "base"]);
    });
  });
