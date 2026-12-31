// SW-1696: an open PR merged while its session was still fixing a review comment, because nothing on the PR said so.
// `pr hold` makes it a draft with the reason, out of the merge queue; `pr push` marks it ready again.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { slotFreedBy } from "../dist/check_in.js";
import { getReposRoot } from "../dist/config.js";
import { holdPr } from "../dist/pr_hold.js";
import {
  claimCallbacks,
  openPrs,
  pushPrs,
  readPrFiles,
  refreshPrStatus,
  wakeMessage,
  writePrFields,
} from "../dist/pr_lifecycle.js";
import { buildPrRulesMd } from "../dist/pr_rules.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";
import { clean, deps, icmWorkspace, prFile } from "./gate-helpers.mjs";

pinWerkmeisterRoot();
process.env.WERKMEISTER_WORKSPACES_ROOT = os.tmpdir(); // where icmWorkspace puts its workspaces

const URL9 = "https://github.com/o/app/pull/9";
const WHY = "fixing the race ann found";

/** A workspace with an open PR on its own branch, and a gh that keeps that PR's state. */
function world(pr = {}, { extra = "", fail = {}, url = URL9, suffix = "" } = {}) {
  const ws = icmWorkspace();
  const branch = `${os.userInfo().username}/${path.basename(ws)}${suffix}`;
  // A worktree of the registered repo `app`, as init makes it: a .git file, not icmWorkspace's folder.
  const gitdir = path.join(getReposRoot(), "app", ".git", "worktrees", "app");
  fs.mkdirSync(gitdir, { recursive: true });
  fs.rmSync(path.join(ws, "app", ".git"), { recursive: true });
  fs.writeFileSync(path.join(ws, "app", ".git"), `gitdir: ${gitdir}\n`);
  const text = prFile({ status: "open", extra: `url: ${url}\n${extra}` });
  const file = path.join(ws, "stages", "03_propose", "output", "pr-app.md");
  fs.writeFileSync(file, text.replace("branch: me/ws", `branch: ${branch}`));
  const state = {
    id: "PR_9",
    state: "OPEN",
    isDraft: false,
    isCrossRepository: false,
    headRefName: branch,
    isInMergeQueue: false,
    ...pr,
  };
  const d = deps([]);
  const calls = [];
  d.run = async (bin, args) => {
    const line = [bin, ...args].join(" ");
    calls.push(line);
    const failed = Object.entries(fail).find(([part]) => line.includes(part));
    if (failed) return { code: 1, stdout: "", stderr: failed[1] };
    if (line.endsWith("remote get-url origin"))
      return { code: 0, stdout: "git@github.com:o/app.git\n", stderr: "" };
    if (line.includes("isInMergeQueue"))
      return { code: 0, stdout: JSON.stringify({ data: { resource: state } }), stderr: "" };
    if (line === `gh pr ready --undo ${URL9}`) state.isDraft = true;
    if (line === `gh pr ready ${URL9}`) state.isDraft = false;
    if (line.includes("dequeuePullRequest")) state.isInMergeQueue = false;
    return { code: 0, stdout: "", stderr: "" };
  };
  const writes = () => calls.filter((c) => /pr ready|pr comment|mutation/.test(c));
  return { ws, d, state, calls, writes, fm: () => readPrFiles(ws)[0].fm };
}

test("pr hold makes the open PR a draft, says why on it, and records the hold (SW-1696)", async () => {
  const w = world();
  try {
    const r = await holdPr(w.ws, "app", { reason: WHY }, w.d);
    assert.equal(r.ok, true, r.lines.join("\n"));
    assert.equal(w.state.isDraft, true);
    const [draft, comment, ...rest] = w.writes();
    assert.equal(draft, `gh pr ready --undo ${URL9}`);
    assert.ok(comment.startsWith(`gh pr comment ${URL9} --body `), comment);
    assert.ok(comment.includes(WHY));
    // pr watch skips the session's own comments by this footer.
    assert.match(comment, /Generated with \[Claude Code\]/);
    assert.deepEqual(rest, []);
    assert.equal(w.fm().fixing, WHY);
  } finally {
    clean(w.ws);
  }
});

test("pr hold takes a PR that is already queued out of the merge queue (SW-1696)", async () => {
  const w = world({ isInMergeQueue: true });
  try {
    const r = await holdPr(w.ws, undefined, { reason: WHY }, w.d);
    assert.equal(r.ok, true, r.lines.join("\n"));
    assert.deepEqual([w.state.isDraft, w.state.isInMergeQueue], [true, false]);
    assert.match(r.lines.join("\n"), /taken out of the merge queue/);
  } finally {
    clean(w.ws);
  }
});

test("pr hold says NOT on hold when the PR stays queued, or merges first (SW-1696)", async () => {
  const queued = world({ isInMergeQueue: true }, { fail: { dequeuePullRequest: "forbidden" } });
  try {
    const r = await holdPr(queued.ws, "app", { reason: WHY }, queued.d);
    assert.equal(r.ok, false);
    assert.match(r.lines.join("\n"), /NOT on hold: .*still in the merge queue.*forbidden/s);
  } finally {
    clean(queued.ws);
  }
  const merged = world({ state: "MERGED" });
  try {
    const r = await holdPr(merged.ws, "app", { reason: WHY }, merged.d);
    assert.equal(r.ok, false);
    assert.match(r.lines[0], /MERGED.*werkmeister pr new/s);
    assert.deepEqual(merged.writes(), []);
  } finally {
    clean(merged.ws);
  }
});

test("a gh that can't make the draft leaves no hold recorded (SW-1696)", async () => {
  const w = world({}, { fail: { "pr ready --undo": "no permission" } });
  try {
    const r = await holdPr(w.ws, "app", { reason: WHY }, w.d);
    assert.equal(r.ok, false);
    assert.match(r.lines.join("\n"), /NOT on hold.*no permission/s);
    assert.equal(w.fm().fixing, undefined);
  } finally {
    clean(w.ws);
  }
});

test("pr hold --done marks the PR ready and drops the hold; a second hold works after it (SW-1696)", async () => {
  const w = world();
  try {
    await holdPr(w.ws, "app", { reason: WHY }, w.d);
    assert.equal(await slotFreedBy(w.ws), null, "SW-1726: the fix uses a session slot");
    const r = await holdPr(w.ws, "app", { done: true }, w.d);
    assert.equal(r.ok, true, r.lines.join("\n"));
    assert.equal(w.state.isDraft, false);
    assert.equal(w.fm().fixing, undefined);
    assert.equal(await slotFreedBy(w.ws), "pr-open");
    assert.equal((await holdPr(w.ws, "app", { reason: "again" }, w.d)).ok, true);
    assert.deepEqual([w.state.isDraft, w.fm().fixing], [true, "again"]);
  } finally {
    clean(w.ws);
  }
});

test("a draft someone else made, or a `hold:` PR, never becomes ready through pr hold (SW-1696)", async () => {
  const theirs = world({ isDraft: true });
  try {
    const r = await holdPr(theirs.ws, "app", { reason: WHY }, theirs.d);
    assert.equal(r.ok, true, r.lines.join("\n"));
    assert.match(r.lines.join("\n"), /already a draft, so it stays one/);
    assert.doesNotMatch(r.lines.join("\n"), /marks it ready again/);
    assert.equal(theirs.fm().fixing, undefined);
    await holdPr(theirs.ws, "app", { done: true }, theirs.d);
    assert.equal(theirs.state.isDraft, true);
  } finally {
    clean(theirs.ws);
  }
  const held = world({ isDraft: true }, { extra: `hold: "a ruleset first"\nfixing: ${WHY}\n` });
  try {
    const r = await holdPr(held.ws, "app", { done: true }, held.d);
    assert.equal(held.state.isDraft, true);
    assert.match(r.lines.join("\n"), /stays a draft: a ruleset first/);
    assert.equal(held.fm().fixing, undefined);
    assert.equal(held.fm().hold, "a ruleset first");
  } finally {
    clean(held.ws);
  }
});

test("a hold on a PR that merged anyway is dropped by --done, with nothing marked ready (SW-1696)", async () => {
  const w = world({ state: "MERGED" }, { extra: `fixing: ${WHY}\n` });
  try {
    await holdPr(w.ws, "app", { done: true }, w.d);
    assert.deepEqual(w.writes(), []);
    assert.equal(w.fm().fixing, undefined);
  } finally {
    clean(w.ws);
  }
});

test("a gh that made the draft but reported an error leaves a hold that --done can lift (SW-1696)", async () => {
  const w = world();
  const { run } = w.d;
  w.d.run = async (bin, args) => {
    const r = await run(bin, args);
    return args.includes("--undo") ? { code: 1, stdout: "", stderr: "timed out" } : r;
  };
  try {
    const r = await holdPr(w.ws, "app", { reason: WHY }, w.d);
    assert.equal(r.ok, true, r.lines.join("\n"));
    assert.deepEqual([w.state.isDraft, w.fm().fixing], [true, WHY]);
    await holdPr(w.ws, "app", { done: true }, w.d);
    assert.equal(w.state.isDraft, false);
  } finally {
    clean(w.ws);
  }
});

test("pr hold reaches no PR in another repo, and no other workspace's branch (SW-1696)", async () => {
  const cases = [
    [{ url: "https://github.com/evil/app/pull/9" }, /not a PR on app's origin \(o\/app\)/],
    [{ url: "https://github.com/evil/x/pull/1?u=github.com/o/app/pull/9" }, /not a PR on app's/],
    [{ url: "https://github.com/o/app/pull/9/../../../../evil/x/pull/1" }, /not a PR on app's/],
    // The branch of a workspace whose name starts with this one's.
    [{ suffix: "-bar" }, /not this workspace's own/],
  ];
  for (const [opts, why] of cases) {
    // Already a draft: then only the comment is left, which needs no write access to a public repo.
    const w = world({ isDraft: true }, { ...opts, extra: `fixing: ${WHY}\n` });
    try {
      for (const ask of [{ reason: WHY }, { done: true }]) {
        const r = await holdPr(w.ws, "app", ask, w.d);
        assert.equal(r.ok, false, JSON.stringify(opts));
        assert.match(r.lines[0], why);
      }
      assert.deepEqual(w.writes(), []);
    } finally {
      clean(w.ws);
    }
  }
});

test("a made-up workspace inside this one can't hold another workspace's PR (SW-1696)", async () => {
  const w = world();
  const other = "sw-1700";
  const nested = path.join(w.ws, "x", other);
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), "nested-"));
  try {
    fs.cpSync(w.ws, copy, { recursive: true });
    fs.mkdirSync(path.dirname(nested));
    fs.renameSync(copy, nested);
    w.state.headRefName = `${os.userInfo().username}/${other}`;
    writePrFields(readPrFiles(nested)[0], { branch: w.state.headRefName });
    const r = await holdPr(nested, "app", { reason: WHY }, w.d);
    assert.equal(r.ok, false);
    assert.match(r.lines[0], /is not a workspace directly in/);
    // The same through a link named like the other workspace.
    const link = path.join(w.ws, "x", "link", other);
    fs.mkdirSync(path.dirname(link));
    fs.symlinkSync(w.ws, link);
    writePrFields(readPrFiles(w.ws)[0], { branch: w.state.headRefName });
    const l = await holdPr(link, "app", { reason: WHY }, w.d);
    assert.equal(l.ok, false);
    assert.match(l.lines[0], /not this workspace's own/);
    assert.deepEqual(w.writes(), []);
  } finally {
    clean(w.ws);
    fs.rmSync(copy, { recursive: true, force: true });
  }
});

test("a PR file that links out of the workspace is not written, also when swapped in mid-run (SW-1696)", async () => {
  for (const when of ["before", "during"]) {
    const w = world();
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "outside-"));
    try {
      const { path: file } = readPrFiles(w.ws)[0];
      const target = path.join(outside, "pr-app.md");
      const text = fs.readFileSync(file, "utf8");
      const swap = () => {
        fs.writeFileSync(target, text);
        fs.rmSync(file);
        fs.symlinkSync(target, file);
      };
      if (when === "before") swap();
      const { run } = w.d;
      w.d.run = async (bin, args) => {
        const r = await run(bin, args);
        if (when === "during" && !fs.existsSync(target)) swap();
        return r;
      };
      const r = await holdPr(w.ws, "app", { reason: WHY }, w.d);
      assert.equal(r.ok, false, when);
      assert.match(r.lines[0], /links out of the workspace/);
      assert.equal(fs.readFileSync(target, "utf8"), text);
      assert.deepEqual(w.writes(), []);
    } finally {
      clean(w.ws);
      fs.rmSync(outside, { recursive: true, force: true });
    }
  }
});

test("a queued PR leaves the merge queue even when it can't become a draft (SW-1696)", async () => {
  const w = world({ isInMergeQueue: true }, { fail: { "pr ready --undo": "no permission" } });
  try {
    const r = await holdPr(w.ws, "app", { reason: WHY }, w.d);
    assert.equal(r.ok, false);
    assert.equal(w.state.isInMergeQueue, false);
    assert.match(r.lines[0], /NOT on hold: no permission.*taken out of the merge queue/s);
  } finally {
    clean(w.ws);
  }
});

test("pr hold works on a `pr new` follow-up once the first PR merged (SW-1696)", async () => {
  const w = world({}, { suffix: "-fix" });
  try {
    const own = `${os.userInfo().username}/${path.basename(w.ws)}`;
    fs.writeFileSync(
      path.join(w.ws, "stages", "03_propose", "output", "pr-app-1.md"),
      prFile({ status: "merged", extra: "worktree: app\n" }).replace(
        "branch: me/ws",
        `branch: ${own}`,
      ),
    );
    const r = await holdPr(w.ws, "app", { reason: WHY }, w.d);
    assert.equal(r.ok, true, r.lines.join("\n"));
    assert.equal(w.state.isDraft, true);
  } finally {
    clean(w.ws);
  }
});

// Pre-approved, and the PR file is agent-editable: it reaches only the workspace's own open PR.
test("pr hold refuses a PR that is not from this workspace's own branch, writing nothing (SW-1696)", async () => {
  for (const pr of [{ headRefName: "someone/feature" }, { isCrossRepository: true }]) {
    const w = world(pr);
    try {
      for (const ask of [{ reason: WHY }, { done: true }]) {
        if (ask.done) writePrFields(readPrFiles(w.ws)[0], { fixing: WHY });
        const r = await holdPr(w.ws, "app", ask, w.d);
        assert.equal(r.ok, false);
        assert.match(r.lines[0], /not this workspace's own/);
      }
      assert.deepEqual(w.writes(), []);
    } finally {
      clean(w.ws);
    }
  }
});

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

test("pr push marks a held PR ready again after the push, and touches no other PR's draft state (SW-1696)", async () => {
  await withFixtureWorkspace(
    async (fx) => {
      await withReporter(collectingReporter(), () =>
        initWorkspace({}, fx.workspace, { build: false }),
      );
      const amend = (text) => {
        fs.writeFileSync(path.join(fx.repo, "one.txt"), text);
        git(fx.repo, "add", "one.txt");
      };
      amend("1\n");
      git(fx.repo, "commit", "-qm", "SW-1 first");
      const open = await openPrs(fx.workspace, undefined, undefined, { wait: false });
      assert.equal(open.ok, true, open.lines.join("\n"));
      const url = readPrFiles(fx.workspace)[0].fm.url;
      const ready = () =>
        fs
          .readFileSync(fx.ghLog, "utf8")
          .split("\n")
          .filter((l) => l.startsWith("pr ready"));

      amend("2\n");
      git(fx.repo, "commit", "-q", "--amend", "--no-edit");
      assert.equal((await pushPrs(fx.workspace)).ok, true);
      assert.deepEqual(ready(), [], "no hold, no gh pr ready");

      const hold = await holdPr(fx.workspace, undefined, { reason: WHY });
      assert.equal(hold.ok, true, hold.lines.join("\n"));
      // The fix isn't committed yet, so there is nothing to push: the PR must stay a draft.
      const early = await pushPrs(fx.workspace);
      assert.equal(early.ok, true, early.lines.join("\n"));
      assert.match(early.lines.join("\n"), /nothing to push.*still on hold.*pr hold app --done/s);
      assert.deepEqual(ready(), [`pr ready --undo ${url}`]);
      assert.equal(readPrFiles(fx.workspace)[0].fm.fixing, WHY);
      assert.equal(await slotFreedBy(fx.workspace), null, "SW-1726: the fix uses a session slot");
      amend("3\n");
      git(fx.repo, "commit", "-q", "--amend", "--no-edit");
      const push = await pushPrs(fx.workspace);
      assert.equal(push.ok, true, push.lines.join("\n"));
      assert.match(push.lines.join("\n"), /ready to merge again/);
      assert.deepEqual(ready(), [`pr ready --undo ${url}`, `pr ready ${url}`]);
      assert.equal(readPrFiles(fx.workspace)[0].fm.fixing, undefined);
      assert.equal(await slotFreedBy(fx.workspace), "pr-open");

      // A refused push leaves the PR on hold.
      await holdPr(fx.workspace, undefined, { reason: WHY });
      fs.writeFileSync(path.join(fx.repo, "one.txt"), "dirty\n");
      assert.equal((await pushPrs(fx.workspace)).ok, false);
      assert.equal(ready().at(-1), `pr ready --undo ${url}`);
      assert.equal(readPrFiles(fx.workspace)[0].fm.fixing, WHY);
    },
    { gate: true, worktrees: true, ghHead: "origin" },
  );
});

test("a repo's name is not a reason, and with two open PRs the repo must be named (SW-1696)", async () => {
  const w = world();
  try {
    // `lib` is a worktree with no PR file yet.
    fs.mkdirSync(path.join(w.ws, "lib", ".git"), { recursive: true });
    for (const reason of ["app", "lib", " "]) {
      const forgot = await holdPr(w.ws, undefined, { reason }, w.d);
      assert.equal(forgot.ok, false, reason);
      assert.match(forgot.lines[0], /needs its reason/);
    }
    const second = path.join(w.ws, "stages", "03_propose", "output", "pr-lib.md");
    fs.writeFileSync(second, prFile({ status: "open", extra: `url: ${URL9}0\n` }));
    const two = await holdPr(w.ws, undefined, { reason: WHY }, w.d);
    assert.equal(two.ok, false);
    assert.match(two.lines[0], /2 open PRs; name one: app, lib/);
    assert.deepEqual(w.writes(), []);
    assert.equal((await holdPr(w.ws, "app", { reason: WHY }, w.d)).ok, true);
  } finally {
    clean(w.ws);
  }
});

test("pr hold says when its reason is not on the PR, or the PR may still be queued (SW-1696)", async () => {
  const mute = world({}, { fail: { "pr comment": "no comments" } });
  const stuck = world(
    { isInMergeQueue: true },
    { fail: { dequeuePullRequest: "no queue access", "pr ready --undo": "no permission" } },
  );
  try {
    const a = await holdPr(mute.ws, "app", { reason: WHY }, mute.d);
    assert.equal(a.ok, false);
    assert.match(a.lines.join("\n"), /the reason is not on the PR: no comments/);
    assert.equal(mute.state.isDraft, true);
    assert.equal(mute.fm().fixing, WHY);
    const b = await holdPr(stuck.ws, "app", { reason: WHY }, stuck.d);
    assert.equal(b.ok, false);
    assert.match(b.lines[0], /NOT on hold: .*may still be in the merge queue.*no queue access/);
  } finally {
    clean(mute.ws);
    clean(stuck.ws);
  }
});

test("a hold gh can't lift stays recorded and says so (SW-1696)", async () => {
  const w = world(
    { isDraft: true },
    { extra: `fixing: ${WHY}\n`, fail: { "pr ready": "no permission" } },
  );
  try {
    const r = await holdPr(w.ws, "app", { done: true }, w.d);
    assert.equal(r.ok, false);
    assert.match(r.lines[0], /still a draft: no permission; run werkmeister pr hold app --done/);
    assert.equal(w.fm().fixing, WHY);
  } finally {
    clean(w.ws);
  }
});

test("pr status names the hold, and a PR that closed drops it (SW-1696)", async () => {
  const w = world({}, { extra: `session: s-1\nfixing: ${WHY}\n` });
  try {
    const view = (state) => {
      const pr = { state, number: 9, headRefOid: "1111111", baseRefName: "main", comments: [] };
      const stdout = JSON.stringify({ ...pr, statusCheckRollup: [], reviews: [] });
      return deps([[/^gh pr view/, { stdout }]]);
    };
    const status = await refreshPrStatus(w.ws, view("OPEN"));
    assert.ok(
      status.lines.includes(
        `app: put on hold by pr hold: ${WHY} (lift it: werkmeister pr hold app --done)`,
      ),
      status.lines.join("\n"),
    );
    await claimCallbacks([w.ws], { desktop: false }, view("CLOSED"), path.join(w.ws, "lock"));
    assert.equal(w.fm().status, "closed");
    assert.equal(w.fm().fixing, undefined);
  } finally {
    clean(w.ws);
  }
});

test("the wake for a review with no threads names the repo in the command (SW-1696)", async () => {
  const w = world({}, { extra: `session: s-1\nnotified_review: "2026-10-31T09:00:00Z"\n` });
  try {
    const view = {
      ...{ state: "OPEN", number: 9, headRefOid: "1111111", baseRefName: "main" },
      ...{ mergeable: "MERGEABLE", statusCheckRollup: [], comments: [] },
      reviews: [
        {
          ...{ id: "PRR_1", author: { login: "ann" }, state: "COMMENTED", body: "rename it" },
          submittedAt: "2026-10-31T10:00:00Z",
        },
      ],
    };
    const d = deps([[/^gh pr view/, { stdout: JSON.stringify(view) }]]);
    const r = await claimCallbacks([w.ws], { desktop: false }, d, path.join(w.ws, "watch.lock"));
    assert.equal(r.claimed.length, 1, r.lines.join("\n"));
    const { message } = r.claimed[0];
    assert.match(message, /werkmeister pr hold app "<what you are fixing>"/);
    assert.match(message, /werkmeister pr hold app --done/);
    assert.doesNotMatch(message, /pr thread/);
  } finally {
    clean(w.ws);
  }
});

test("rule 5 and the review wake name the command (SW-1696)", () => {
  const rule5 = buildPrRulesMd("stages/04_propose/output/")
    .split("\n")
    .find((l) => l.startsWith("5. "));
  assert.match(rule5, /werkmeister pr hold \[repo\] "<what you are fixing>"/);
  assert.match(rule5, /werkmeister pr hold --done/);
  const review = wakeMessage(URL9, [{ kind: "review", quote: "ann: rename it" }]);
  assert.match(review, /werkmeister pr hold "<what you are fixing>"/);
  assert.doesNotMatch(
    wakeMessage(URL9, [{ kind: "check", name: "test", cause: "x" }]),
    /pr hold/,
    "a failed check already blocks the merge",
  );
});
