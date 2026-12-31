// SW-1709: the pre-approved PR commands act only for the real workspace they run from. An agent can make a folder
// that looks like another workspace inside its own, or make its PR file a link to a file elsewhere.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { getReposRoot } from "../dist/config.js";
import {
  autosquash,
  defaultDeps,
  newPr,
  pushPrs,
  readPrFiles,
  rebasePrs,
  threadVerdict,
  writePrFields,
} from "../dist/pr_lifecycle.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";
import { clean, deps, icmWorkspace, prFile } from "./gate-helpers.mjs";

pinWerkmeisterRoot();
process.env.WERKMEISTER_WORKSPACES_ROOT = os.tmpdir(); // where icmWorkspace puts its workspaces

const URL9 = "https://github.com/o/app/pull/9";
const branchOf = (name) => `${os.userInfo().username}/${name}`;

/** A workspace whose `app` is a worktree of the registered repo, with an open, conflicted PR on *branch*. */
function workspace(branch) {
  const ws = icmWorkspace({ files: { app: prFile({ status: "open", extra: `url: ${URL9}\n` }) } });
  const gitdir = path.join(getReposRoot(), "app", ".git", "worktrees", "app");
  fs.mkdirSync(gitdir, { recursive: true });
  fs.rmSync(path.join(ws, "app", ".git"), { recursive: true });
  fs.writeFileSync(path.join(ws, "app", ".git"), `gitdir: ${gitdir}\n`);
  writePrFields(readPrFiles(ws)[0], {
    branch: branch ?? branchOf(path.basename(ws)),
    conflict_head: "abc123",
  });
  return ws;
}

/** git and gh for a pushable PR on *branch* with one open review thread; *after* runs after each call. */
function world(branch, after = () => {}, answers = []) {
  const thread = {
    id: "PRRT_1",
    isResolved: false,
    isOutdated: false,
    path: "a.ts",
    comments: { nodes: [{ url: `${URL9}#r1`, diffHunk: "+x" }] },
  };
  const pullRequest = {
    headRefOid: "abc123",
    headRefName: branch,
    reviewThreads: { nodes: [thread] },
  };
  const d = deps([
    ...answers,
    [/reviewThreads/, { stdout: JSON.stringify({ data: { repository: { pullRequest } } }) }],
    [/rev-parse --abbrev-ref HEAD$/, { stdout: `${branch}\n` }],
    [/rev-list --merges --count /, { stdout: "0\n" }],
    [/rev-parse HEAD$/, { stdout: "new777\n" }],
    [/log -g -n 500 /, { stdout: "abc123\n" }],
    [/ls-remote origin /, { stdout: `abc123\trefs/heads/${branch}\n` }],
  ]);
  const { run } = d;
  d.run = async (bin, args) => {
    const r = await run(bin, args);
    after([bin, ...args].join(" "));
    return r;
  };
  return d;
}

const COMMANDS = {
  push: (ws, d) => pushPrs(ws, "app", d),
  autosquash: (ws, d) => autosquash(ws, "app", d),
  rebase: (ws, d) => rebasePrs(ws, "app", d),
  thread: (ws, d) => threadVerdict(ws, "app", "PRRT_1", { declined: "no" }, d),
};
const outward = (d) => d.calls.filter((c) => / push |mutation/.test(c));

for (const [name, command] of Object.entries(COMMANDS))
  test(`pr ${name} refuses a made-up workspace inside this one, running nothing (SW-1709)`, async () => {
    const ws = workspace();
    const other = "sw-1700";
    const copy = workspace(branchOf(other));
    const nested = path.join(ws, "x", other);
    try {
      fs.mkdirSync(path.dirname(nested));
      fs.renameSync(copy, nested);
      const d = world(branchOf(other));
      const r = await command(nested, d);
      assert.equal(r.ok, false, r.lines.join("\n"));
      assert.match(r.lines[0], /refused: .*sw-1700 is not a workspace directly in/);
      assert.deepEqual(d.calls, []);
    } finally {
      clean(ws);
      fs.rmSync(copy, { recursive: true, force: true });
    }
  });

for (const [name, command] of Object.entries(COMMANDS))
  test(`pr ${name} takes its branch from the real folder, not a link's name (SW-1709)`, async () => {
    const other = branchOf("sw-1700");
    const ws = workspace(other);
    const link = path.join(ws, "x", "sw-1700");
    try {
      fs.mkdirSync(path.dirname(link));
      fs.symlinkSync(ws, link);
      const d = world(other);
      const r = await command(link, d);
      assert.equal(r.ok, false, r.lines.join("\n"));
      assert.match(r.lines[0], /refused: .*not this workspace's/);
      assert.deepEqual(outward(d), []);
    } finally {
      clean(ws);
    }
  });

test("a workspaces root that does not exist is a refusal, not a crash (SW-1709)", async () => {
  const ws = workspace();
  const root = process.env.WERKMEISTER_WORKSPACES_ROOT;
  process.env.WERKMEISTER_WORKSPACES_ROOT = path.join(ws, "no-such-root");
  try {
    const r = await COMMANDS.push(ws, world(branchOf(path.basename(ws))));
    assert.equal(r.ok, false);
    assert.match(r.lines[0], /refused: .*is not a workspace directly in .*no-such-root/);
  } finally {
    process.env.WERKMEISTER_WORKSPACES_ROOT = root;
    clean(ws);
  }
});

test("pr thread keeps the branch it started with when the folder is swapped during its calls (SW-1709)", async () => {
  const other = branchOf("sw-1700");
  const ws = workspace(other);
  const away = fs.mkdtempSync(path.join(os.tmpdir(), "away-"));
  try {
    const d = world(other, (call) => {
      if (!/reviewThreads/.test(call) || fs.lstatSync(ws).isSymbolicLink()) return;
      fs.renameSync(ws, path.join(away, "sw-1700"));
      fs.symlinkSync(path.join(away, "sw-1700"), ws);
    });
    const r = await COMMANDS.thread(ws, d);
    assert.equal(r.ok, false, r.lines.join("\n"));
    assert.match(r.lines[0], /not this workspace's own/);
    assert.deepEqual(outward(d), []);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(away, { recursive: true, force: true });
  }
});

test("pr push does not commit in the workspace folder, whose .git the agent can replace (SW-1709)", async () => {
  const ws = workspace();
  try {
    const d = world(branchOf(path.basename(ws)));
    d.commitRecord = async () => assert.fail("committed the record");
    const r = await COMMANDS.push(ws, d);
    assert.equal(r.ok, true, r.lines.join("\n"));
    assert.match(r.lines[0], /pushed .*\ncommit .*pr-app\.md/s);
  } finally {
    clean(ws);
  }
});

test("pr autosquash folds in a private folder, whatever .werkmeister and its .gate link to (SW-1709)", async () => {
  await withFixtureWorkspace(
    async (fx) => {
      const git = (...args) => execFileSync("git", args, { cwd: fx.repo, encoding: "utf8" });
      for (const [text, msg] of [
        ["1", "SW-1 first"],
        ["2", "fixup! SW-1 first"],
      ]) {
        fs.writeFileSync(path.join(fx.repo, "a.txt"), text);
        git("add", "a.txt");
        git("commit", "-qm", msg);
      }
      const outside = path.join(fx.root, "outside");
      fs.mkdirSync(path.join(outside, "rebase-app"), { recursive: true });
      fs.writeFileSync(path.join(outside, "rebase-app", "keep"), "x");
      const gate = path.join(fx.workspace, ".werkmeister", ".gate");
      fs.rmSync(gate, { recursive: true, force: true });
      fs.symlinkSync(outside, gate);
      fs.renameSync(path.dirname(gate), path.join(fx.root, "dot"));
      fs.symlinkSync(path.join(fx.root, "dot"), path.dirname(gate));
      const tmp = path.join(fx.root, "tmp");
      fs.mkdirSync(tmp);
      const before = process.env.TMPDIR;
      process.env.TMPDIR = tmp;
      const real = defaultDeps();
      let clone = "";
      let mode = 0;
      try {
        const r = await autosquash(fx.workspace, undefined, {
          ...real,
          run: (bin, args, ...rest) => {
            if (args.includes("clone")) {
              clone = args.at(-1);
              mode = fs.statSync(path.dirname(clone)).mode & 0o777;
            }
            return real.run(bin, args, ...rest);
          },
        });
        assert.equal(r.ok, true, r.lines.join("\n"));
        assert.match(r.lines[0], /folded 1 commit/);
      } finally {
        if (before === undefined) delete process.env.TMPDIR;
        else process.env.TMPDIR = before;
      }
      assert.ok(clone.startsWith(tmp + path.sep), clone);
      assert.equal(mode, 0o700, "no other user can get in");
      assert.deepEqual(fs.readdirSync(tmp), [], "the copy is removed");
      assert.deepEqual(fs.readdirSync(path.join(outside, "rebase-app")), ["keep"]);
    },
    { worktrees: true },
  );
});

test("pr new refuses a slug whose branch another workspace's name covers (SW-1709)", async () => {
  const ws = workspace();
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "elsewhere-"));
  const root = process.env.WERKMEISTER_WORKSPACES_ROOT;
  const cut = async (slug) => {
    writePrFields(
      readPrFiles(ws).find((f) => f.stem === "app"),
      { status: "shipped" },
    );
    const d = world(branchOf(path.basename(ws)));
    try {
      return (await newPr(ws, "app", slug, d)).ok;
    } catch (e) {
      assert.ok(!d.calls.some((c) => / switch /.test(c)));
      return e.message;
    } finally {
      fs.rmSync(path.join(ws, "stages", "03_propose", "output", `pr-app-${slug}.md`), {
        force: true,
      });
    }
  };
  try {
    fs.mkdirSync(`${ws}-fix`);
    fs.symlinkSync(elsewhere, `${ws}-disk`); // a workspace kept on another disk
    for (const slug of ["fix", "fix-more", "disk"])
      assert.match(String(await cut(slug)), /belongs to the workspace .*-(fix|disk)/, slug);
    // Neither a longer word nor a stray file is a workspace that owns the branch.
    fs.writeFileSync(`${ws}-notes`, "");
    for (const slug of ["fixes", "notes"]) assert.equal(await cut(slug), true, slug);
    process.env.WERKMEISTER_WORKSPACES_ROOT = path.join(ws, "no-such-root");
    assert.equal(await cut("fix"), true, "no root, no other workspace");
  } finally {
    process.env.WERKMEISTER_WORKSPACES_ROOT = root;
    for (const extra of ["-fix", "-disk", "-notes"])
      fs.rmSync(ws + extra, { recursive: true, force: true });
    fs.rmSync(elsewhere, { recursive: true, force: true });
    clean(ws);
  }
});

/** `swap` moves *ws*'s PR file out of the workspace and leaves a link to it, made by *link*. */
function linkOut(ws, link) {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "outside-"));
  const { path: file } = readPrFiles(ws)[0];
  const target = path.join(outside, "pr-app.md");
  const text = fs.readFileSync(file, "utf8");
  return {
    outside,
    swap: () => {
      fs.writeFileSync(target, text);
      fs.rmSync(file);
      link(target, file);
    },
    assertUnwritten: () => assert.equal(fs.readFileSync(target, "utf8"), text),
  };
}

const ask = (ws, d) => threadVerdict(ws, "app", "PRRT_1", { ask: "Keep it?" }, d);
for (const [name, command, act] of [
  ["push", COMMANDS.push, / push --no-verify /],
  ["thread --ask", ask, /addPullRequestReviewThreadReply/],
])
  test(`pr ${name} never writes a PR file that links out of the workspace (SW-1709)`, async () => {
    // `during`: the file becomes a link once the command has acted on GitHub and only the write is left.
    for (const [when, link] of [
      ["before", fs.symlinkSync],
      ["during", fs.symlinkSync],
      ["before", fs.linkSync],
      ["during", fs.linkSync],
    ]) {
      const ws = workspace();
      const out = linkOut(ws, link);
      try {
        if (when === "before") out.swap();
        const d = world(branchOf(path.basename(ws)), (call) => {
          if (when === "during" && act.test(call)) out.swap();
        });
        const r = await command(ws, d);
        assert.equal(r.ok, false, when);
        assert.match(r.lines.join("\n"), /links out of the workspace/, when);
        out.assertUnwritten();
        assert.equal(outward(d).length, when === "before" ? 0 : 1, when);
      } finally {
        clean(ws);
        fs.rmSync(out.outside, { recursive: true, force: true });
      }
    }
  });

test("pr thread takes a `pr new` follow-up's branch only once the first PR settled, as pr push does (SW-1709)", async () => {
  const ws = workspace();
  const own = branchOf(path.basename(ws));
  try {
    writePrFields(readPrFiles(ws)[0], { branch: `${own}-fix` });
    const first = (status) =>
      fs.writeFileSync(
        path.join(ws, "stages", "03_propose", "output", "pr-app-1.md"),
        prFile({ status, extra: "worktree: app\n" }).replace("branch: me/ws", `branch: ${own}`),
      );
    first("approved");
    const early = world(`${own}-fix`);
    const refused = await COMMANDS.thread(ws, early);
    assert.equal(refused.ok, false);
    assert.match(refused.lines[0], /not this workspace's own/);
    assert.deepEqual(outward(early), []);
    first("merged");
    const after = await COMMANDS.thread(ws, world(`${own}-fix`));
    assert.equal(after.ok, true, after.lines.join("\n"));
    // The agent can write that `merged` itself, so a workspace of that name keeps its branch and its own follow-ups.
    fs.mkdirSync(`${ws}-fix`);
    for (const branch of [`${own}-fix`, `${own}-fix-more`, `${own}-fix/x`]) {
      writePrFields(
        readPrFiles(ws).find((f) => f.stem === "app"),
        { branch },
      );
      for (const command of [COMMANDS.thread, COMMANDS.push]) {
        const d = world(branch);
        const taken = await command(ws, d);
        assert.equal(taken.ok, false, taken.lines.join("\n"));
        assert.match(taken.lines[0], /not this workspace's own/);
        assert.deepEqual(outward(d), []);
      }
    }
  } finally {
    fs.rmSync(`${ws}-fix`, { recursive: true, force: true });
    clean(ws);
  }
});
