// SW-1642: the branch's commits, their files and the ticks, against real git repos.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  BranchReviews,
  commitLabel,
  dropGoneTicks,
  filesOf,
  loadReview,
  readBlob,
  setTicks,
  ticksOf,
} from "../out/review.js";
import { commit, git, seedRepo } from "../scripts/review-fixture.mjs";

/** A workspaces root holding one workspace with a seeded repo per name. */
function fixture(t, ...repos) {
  const root = mkdtempSync(join(tmpdir(), "review-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const ws = join(root, "ws");
  const shas = repos.map((r) => seedRepo(join(ws, "code", r)));
  return { root, ws, dir: join(ws, "code", repos[0]), shas };
}

/** vscode.Memento, in memory. */
function memento() {
  const map = new Map();
  return {
    keys: () => [...map.keys()],
    get: (k) => map.get(k),
    update: async (k, v) => void (v === undefined ? map.delete(k) : map.set(k, v)),
  };
}

const names = (c) => c.files.map((f) => f.status + " " + f.path);

test("lists the branch's own commits, oldest first, with main ahead and nothing pushed", async (t) => {
  const { ws, shas } = fixture(t, "api");
  const [repo] = await loadReview(ws);
  assert.equal(repo.error, undefined);
  assert.deepEqual(
    repo.commits.map((c) => c.sha),
    shas[0],
  );
  assert.equal(repo.commits[0].subject, "SW-1 session: return when it expires");
  assert.match(repo.commits[0].message, /The web client shows it\.$/);
  assert.deepEqual(repo.commits.map(commitLabel), ["SW-1", "SW-2", shas[0][2].slice(0, 8)]);
});

test("each commit has its files: added, deleted, renamed, changed, odd names; none on an empty one", async (t) => {
  const { ws, dir } = fixture(t, "api");
  commit(dir, "empty");
  const [{ commits }] = await loadReview(ws);
  assert.deepEqual(commits.map(names), [
    ["M src/session.py"],
    ["A docs/expiry.md", "A docs/icon.png", "R docs/sessions #é.md", "D legacy.txt"],
    ["M src/session.py"],
    [],
  ]);
  const [added, , renamed, deleted] = commits[1].files;
  assert.equal(renamed.oldPath, "docs/old name.md");
  assert.match(added.before, /^0+$/);
  assert.match(deleted.after, /^0+$/);
});

test("a merge commit is left out, and a rename shows whatever the user's git config says", async (t) => {
  const { ws, dir, shas } = fixture(t, "api");
  git(dir, "config", "diff.renames", "false");
  git(dir, "merge", "-q", "--no-edit", "origin/main");
  const [{ commits }] = await loadReview(ws);
  assert.deepEqual(
    commits.map((c) => c.sha),
    shas[0],
  );
  assert.ok(names(commits[1]).includes("R docs/sessions #é.md"));
});

test("the fixture never touches the repo of a git that started it", (t) => {
  const { root, dir } = fixture(t, "caller");
  const refs = () => git(dir, "for-each-ref") + git(dir, "symbolic-ref", "HEAD");
  const before = refs();
  t.after(() => delete process.env.GIT_DIR);
  process.env.GIT_DIR = join(dir, ".git");
  seedRepo(join(root, "seeded"));
  delete process.env.GIT_DIR;
  assert.equal(refs(), before);
  assert.ok(existsSync(join(root, "seeded", ".git")));
});

test("SW-1749: a check finds the first commit, an amend and a reset, and reads nothing in between", async (t) => {
  const { ws, dir } = fixture(t, "api");
  git(dir, "reset", "-q", "--hard", "HEAD~3");
  const reviews = new BranchReviews();
  const subjects = () => reviews.repos.get(ws)[0].commits.map((c) => c.subject);
  assert.equal(await reviews.check([ws]), true);
  assert.deepEqual(subjects(), []);

  const held = reviews.repos.get(ws);
  assert.equal(await reviews.check([ws]), false);
  assert.equal(reviews.repos.get(ws), held);

  commit(dir, "first");
  assert.equal(await reviews.check([ws]), true);
  assert.deepEqual(subjects(), ["first"]);
  git(dir, "commit", "-q", "--allow-empty", "--amend", "-m", "amended");
  await reviews.check([ws]);
  assert.deepEqual(subjects(), ["amended"]);
  git(dir, "reset", "-q", "--hard", "HEAD~1");
  await reviews.check([ws]);
  assert.deepEqual(subjects(), []);
});

test("SW-1749: *all* reads again when only the base moved; a gone workspace is dropped, the others kept", async (t) => {
  const { root, ws, dir, shas } = fixture(t, "api");
  const other = join(root, "other");
  seedRepo(join(other, "code", "api"));
  const reviews = new BranchReviews();
  await reviews.check([ws, other]);
  git(dir, "update-ref", "refs/remotes/origin/main", shas[0][1]);
  assert.equal(await reviews.check([ws, other]), false);
  assert.equal(await reviews.check([ws, other], true), true);
  assert.equal(reviews.repos.get(ws)[0].commits.length, 1);

  // Not listed but on disk: the caller's list is older than the workspace, whose review may be open.
  const held = reviews.repos.get(ws);
  assert.equal(await reviews.check([ws]), false);
  assert.equal(reviews.repos.size, 2);
  rmSync(other, { recursive: true });
  assert.equal(await reviews.check([ws]), true);
  assert.deepEqual([...reviews.repos], [[ws, held]]);
});

test("SW-1749: *all* asked for during a check is done by the next one, once", async (t) => {
  const { ws, dir, shas } = fixture(t, "api");
  const reviews = new BranchReviews();
  await reviews.check([ws]);
  git(dir, "update-ref", "refs/remotes/origin/main", shas[0][1]);
  const running = reviews.check([ws]);
  assert.equal(await reviews.check([ws], true), false);
  assert.equal(await running, false);
  assert.equal(await reviews.check([ws]), true);
  assert.equal(reviews.repos.get(ws)[0].commits.length, 1);
  assert.equal(await reviews.check([ws]), false);
});

test("SW-1749: a planted partial-clone config runs no command when an object is missing", async (t) => {
  const { root, ws, dir, shas } = fixture(t, "api");
  const ran = join(root, "ran");
  git(dir, "config", "core.repositoryFormatVersion", "1");
  git(dir, "config", "extensions.partialClone", "evil");
  git(dir, "config", "remote.evil.promisor", "true");
  git(dir, "config", "remote.evil.url", `ext::sh -c touch% ${ran}`);
  git(dir, "config", "protocol.ext.allow", "always");
  const missing = shas[0][1];
  rmSync(join(dir, ".git", "objects", missing.slice(0, 2), missing.slice(2)));
  const [api] = await loadReview(ws);
  assert.ok(api.error, "the missing commit is reported");
  await assert.rejects(readBlob(root, dir, missing));
  assert.equal(existsSync(ran), false);
});

test("the base in the PR file wins over origin's default branch", async (t) => {
  const { ws, dir, shas } = fixture(t, "api");
  git(dir, "update-ref", "refs/remotes/origin/release", shas[0][1]);
  const out = join(ws, "stages", "04_propose", "output");
  mkdirSync(out, { recursive: true });
  writeFileSync(
    join(out, "pr-api.md"),
    "---\nrepo: api\nbranch: feature\nbase: release\n---\n# T\n",
  );
  const [{ commits }] = await loadReview(ws);
  assert.deepEqual(
    commits.map((c) => c.sha),
    [shas[0][2]],
  );
});

test("two repos both list; one git cannot read says why and the other still lists", async (t) => {
  const { ws, dir } = fixture(t, "api", "web");
  assert.deepEqual(
    (await loadReview(ws)).map((r) => [r.repo, r.commits.length]),
    [
      ["api", 3],
      ["web", 3],
    ],
  );
  git(dir, "update-ref", "-d", "refs/remotes/origin/main");
  const [api, web] = await loadReview(ws);
  assert.match(api.error, /origin\/main/);
  assert.equal(api.commits.length, 0);
  assert.equal(web.commits.length, 3);
});

test("a tick survives a rebase that leaves the file alone, and clears when the change differs", async (t) => {
  const { ws, dir } = fixture(t, "api");
  const store = memento();
  const before = filesOf(await loadReview(ws));
  await setTicks(store, ws, before, true);
  git(dir, "rebase", "-q", "origin/main");
  const rebased = filesOf(await loadReview(ws));
  assert.notEqual(rebased[0].commit.sha, before[0].commit.sha);
  assert.ok(rebased.every((f) => ticksOf(store, ws).has(f.changeId)));

  writeFileSync(join(dir, "src/session.py"), "rewritten\n");
  git(dir, "commit", "-qa", "--amend", "--no-edit");
  const ticks = ticksOf(store, ws);
  const amended = filesOf(await loadReview(ws));
  assert.deepEqual(
    amended.filter((f) => !ticks.has(f.changeId)).map((f) => f.path),
    ["src/session.py"],
  );
  assert.equal(ticks.has(amended.at(-1).changeId), false);
});

test("ticks are per workspace, unticking clears them, and only a gone workspace's are dropped", async (t) => {
  const { root, ws } = fixture(t, "api");
  const store = memento();
  await store.update("sandbox.mergedHidden", true);
  const files = filesOf(await loadReview(ws));
  await setTicks(store, ws, files, true);
  await setTicks(store, ws, [files[0]], false);
  assert.equal(ticksOf(store, ws).size, files.length - 1);
  assert.equal(ticksOf(store, join(root, "other")).size, 0);

  await setTicks(store, join(root, "gone"), files, true);
  await dropGoneTicks(store);
  assert.equal(ticksOf(store, join(root, "gone")).size, 0);
  assert.equal(ticksOf(store, ws).size, files.length - 1);
  assert.equal(store.get("sandbox.mergedHidden"), true);
});

test("a tick in one repo leaves the same change in another repo unticked", async (t) => {
  const { ws } = fixture(t, "api", "web");
  const store = memento();
  const [api, web] = await loadReview(ws);
  await setTicks(store, ws, filesOf([api]), true);
  const ticks = ticksOf(store, ws);
  assert.ok(filesOf([api]).every((f) => ticks.has(f.changeId)));
  assert.ok(!filesOf([web]).some((f) => ticks.has(f.changeId)));
});

test("a submodule change reads as git diff shows it, with an empty side where there was none", async (t) => {
  const { root, ws, dir, shas } = fixture(t, "api");
  git(dir, "update-index", "--add", "--cacheinfo", `160000,${shas[0][0]},lib`);
  git(dir, "commit", "-qm", "add the lib submodule");
  const lib = filesOf(await loadReview(ws)).at(-1);
  assert.equal(lib.path, "lib");
  const side = async (s) => String(await readBlob(root, dir, lib[s], lib.modes[s]));
  assert.equal(await side("after"), `Subproject commit ${shas[0][0]}\n`);
  assert.equal(await side("before"), "");
});

test("readBlob gives a binary file whole and an absent side empty", async (t) => {
  const { root, ws, dir } = fixture(t, "api");
  const png = filesOf(await loadReview(ws)).find((f) => f.path.endsWith(".png"));
  const bytes = await readBlob(root, dir, png.after);
  assert.deepEqual([...bytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  assert.equal((await readBlob(root, dir, png.before)).length, 0);
});

test("readBlob refuses a bad id and any folder outside the workspaces root", async (t) => {
  const { root, ws, dir } = fixture(t, "api");
  const { after } = filesOf(await loadReview(ws))[0];
  for (const oid of ["HEAD", "--help", after + "\n", after.slice(1), undefined])
    await assert.rejects(readBlob(root, dir, oid), /not a git object id/, String(oid));
  for (const bad of [undefined, root, "/", join(root, "..", "x"), root + "-sibling/api"])
    await assert.rejects(readBlob(root, bad, after), /not a folder in/, String(bad));
  // The same id and a folder inside do read, so the refusals above are the checks' own.
  assert.match(String(await readBlob(root, dir, after)), /expires/);
});
