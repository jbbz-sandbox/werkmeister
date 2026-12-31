// SW-1745: the review wake and `pr hold` named `pr push` first, which refuses a new commit, the usual fix.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { getReposRoot } from "../dist/config.js";
import { holdPr } from "../dist/pr_hold.js";
import { readPrFiles, wakeMessage, writePrFields } from "../dist/pr_lifecycle.js";
import { pinWerkmeisterRoot } from "./fixtures.mjs";
import { clean, icmWorkspace, prFile } from "./gate-helpers.mjs";

pinWerkmeisterRoot();
process.env.WERKMEISTER_WORKSPACES_ROOT = os.tmpdir(); // where icmWorkspace puts its workspaces

const URL9 = "https://github.com/o/app/pull/9";
const STEP =
  "for a new commit, git push, then werkmeister pr hold app --done; for a rewrite (an amend, a fold, a rebase), werkmeister pr push app; with nothing to push, only the --done";

test("the review wake names git push for a new commit, and pr push for a rewrite (SW-1745)", () => {
  const m = wakeMessage(URL9, [{ kind: "review", quote: "ann: rename it", repo: "app" }]);
  assert.ok(m.includes(`To mark it ready again: ${STEP}`), m);
});

test("pr hold's own line says the same (SW-1745)", async () => {
  const ws = icmWorkspace({ files: { app: prFile({ status: "open", extra: `url: ${URL9}\n` }) } });
  try {
    const headRefName = `${os.userInfo().username}/${path.basename(ws)}`;
    const gitdir = path.join(getReposRoot(), "app", ".git", "worktrees", "app");
    fs.mkdirSync(gitdir, { recursive: true });
    fs.rmSync(path.join(ws, "app", ".git"), { recursive: true });
    fs.writeFileSync(path.join(ws, "app", ".git"), `gitdir: ${gitdir}\n`);
    writePrFields(readPrFiles(ws)[0], { branch: headRefName });
    const pr = { id: "PR_9", state: "OPEN", isDraft: false, isCrossRepository: false, headRefName };
    const run = async (_bin, args) => {
      if (args.includes("--undo")) pr.isDraft = true;
      const stdout = args.includes("get-url")
        ? "git@github.com:o/app.git\n"
        : JSON.stringify({ data: { resource: pr } });
      return { code: 0, stdout, stderr: "" };
    };
    const r = await holdPr(ws, "app", { reason: "a race" }, { run });
    assert.equal(r.ok, true, r.lines.join("\n"));
    assert.ok(r.lines.includes(`  To mark it ready again: ${STEP}`), r.lines.join("\n"));
  } finally {
    clean(ws);
  }
});
