// SW-1798: right after a push GitHub's API still gives the old PR head for a few seconds, so `pr thread --fixed` refused
// a commit that was already on the branch.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { getReposRoot } from "../dist/config.js";
import { readPrFiles, threadVerdict, writePrFields } from "../dist/pr_lifecycle.js";
import { pinWerkmeisterRoot } from "./fixtures.mjs";
import { clean, deps, icmWorkspace, prFile } from "./gate-helpers.mjs";

pinWerkmeisterRoot();
process.env.WERKMEISTER_WORKSPACES_ROOT = os.tmpdir(); // where icmWorkspace puts its workspaces

const URL9 = "https://github.com/o/app/pull/9";
const OLD = "a".repeat(40);
const FIX = "b".repeat(40);

/** `--fixed FIX` with GitHub giving *heads* in turn (the last one from then on) and origin's branch at *pushed*. */
async function fixed(heads, pushed, { code = 0, state = "OPEN" } = {}) {
  const ws = icmWorkspace({ files: { app: prFile({ status: "open", extra: `url: ${URL9}\n` }) } });
  try {
    const branch = `${os.userInfo().username}/${path.basename(ws)}`;
    const gitdir = path.join(getReposRoot(), "app", ".git", "worktrees", "app");
    fs.mkdirSync(gitdir, { recursive: true });
    fs.rmSync(path.join(ws, "app", ".git"), { recursive: true });
    fs.writeFileSync(path.join(ws, "app", ".git"), `gitdir: ${gitdir}\n`);
    writePrFields(readPrFiles(ws)[0], { branch });
    const d = deps([
      // FIX is on FIX alone.
      [new RegExp(`merge-base --is-ancestor ${FIX} ${OLD}`), { code: 1 }],
      [/ls-remote/, { code, stdout: `${pushed}\trefs/heads/${branch}\n` }],
    ]);
    const run = d.run;
    let reads = 0;
    d.run = async (bin, args, ...rest) => {
      const r = await run(bin, args, ...rest);
      if (!args.some((a) => a.includes("reviewThreads"))) return r;
      const node = {
        ...{ id: "PRRT_1", isResolved: false, isOutdated: false, path: "a.ts" },
        comments: { nodes: [{ url: `${URL9}#r1`, diffHunk: "+x" }] },
      };
      const pullRequest = {
        headRefOid: heads[Math.min(reads++, heads.length - 1)],
        headRefName: branch,
        isCrossRepository: false,
        state,
        reviewThreads: { nodes: [node] },
      };
      return { ...r, stdout: JSON.stringify({ data: { repository: { pullRequest } } }) };
    };
    const slept = [];
    d.sleep = async (ms) => void slept.push(ms);
    const r = await threadVerdict(ws, "app", "PRRT_1", { fixed: FIX }, d);
    return { ...r, slept, mutations: d.calls.filter((c) => /mutation/.test(c)).length };
  } finally {
    clean(ws);
  }
}

test("pr thread --fixed takes a commit already on origin's branch while GitHub still gives the old head (SW-1798)", async () => {
  const r = await fixed([OLD, OLD, FIX], FIX);
  assert.equal(r.ok, true, r.lines.join("\n"));
  assert.equal(r.mutations, 2, "the reply and the resolve");
});

test("pr thread --fixed refuses a commit that was not pushed, without a wait (SW-1798)", async () => {
  const r = await fixed([OLD], OLD);
  assert.equal(r.ok, false);
  assert.match(r.lines[0], /is not on the PR head .*push the fix first/);
  assert.deepEqual([r.slept, r.mutations], [[], 0]);
});

test("pr thread --fixed refuses a commit pushed after the PR merged or closed: it never gets there (SW-1798)", async () => {
  for (const state of ["MERGED", "CLOSED"]) {
    const r = await fixed([OLD], FIX, { state });
    assert.equal(r.ok, false);
    assert.match(r.lines[0], new RegExp(`is not on the PR.*the PR is ${state.toLowerCase()}`));
    assert.equal(r.mutations, 0);
  }
  assert.equal((await fixed([FIX], FIX, { state: "MERGED" })).ok, true, "one it merged with");
});

test("pr thread --fixed refuses when origin's branch can't be read (SW-1798)", async () => {
  for (const r of [await fixed([OLD], ""), await fixed([OLD], FIX, { code: 128 })]) {
    assert.equal(r.ok, false);
    assert.match(r.lines[0], /is not on the PR head/);
    assert.equal(r.mutations, 0);
  }
});
