// SW-1733: a fork's PR from a branch with this workspace's branch name passed `pr thread`'s check, so it could reply on
// and resolve threads on someone else's PR.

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

async function thread(isCrossRepository) {
  const ws = icmWorkspace({ files: { app: prFile({ status: "open", extra: `url: ${URL9}\n` }) } });
  try {
    const branch = `${os.userInfo().username}/${path.basename(ws)}`;
    const gitdir = path.join(getReposRoot(), "app", ".git", "worktrees", "app");
    fs.mkdirSync(gitdir, { recursive: true });
    fs.rmSync(path.join(ws, "app", ".git"), { recursive: true });
    fs.writeFileSync(path.join(ws, "app", ".git"), `gitdir: ${gitdir}\n`);
    writePrFields(readPrFiles(ws)[0], { branch });
    const node = {
      ...{ id: "PRRT_1", isResolved: false, isOutdated: false, path: "a.ts" },
      comments: { nodes: [{ url: `${URL9}#r1`, diffHunk: "+x" }] },
    };
    const pullRequest = {
      ...{ headRefOid: "abc123", headRefName: branch, isCrossRepository },
      reviewThreads: { nodes: [node] },
    };
    const d = deps([
      [/reviewThreads/, { stdout: JSON.stringify({ data: { repository: { pullRequest } } }) }],
    ]);
    const r = await threadVerdict(ws, "app", "PRRT_1", { declined: "no" }, d);
    return { ...r, calls: d.calls };
  } finally {
    clean(ws);
  }
}

test("pr thread refuses a fork's PR whose branch has this workspace's name, and posts nothing (SW-1733)", async () => {
  const r = await thread(true);
  assert.equal(r.ok, false, r.lines.join("\n"));
  assert.match(r.lines[0], /refused: .* is on a fork's /);
  assert.ok(
    r.calls.some((c) =>
      /reviewThreads.*isCrossRepository|isCrossRepository.*reviewThreads/.test(c),
    ),
    "it asks GitHub whether the PR is a fork's",
  );
  assert.deepEqual(
    r.calls.filter((c) => /mutation/.test(c)),
    [],
  );
});

test("pr thread still answers a thread on the workspace's own PR (SW-1733)", async () => {
  const r = await thread(false);
  assert.equal(r.ok, true, r.lines.join("\n"));
  assert.equal(r.calls.filter((c) => /mutation/.test(c)).length, 2, "the reply and the resolve");
});
