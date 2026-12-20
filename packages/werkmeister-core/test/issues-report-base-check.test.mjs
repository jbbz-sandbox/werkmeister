// SW-1332: before filing or fixing a failure in untouched code, check the base's new commits to that file.

import assert from "node:assert/strict";
import { test } from "node:test";
import { trackerById } from "../dist/issue_tracker.js";
import { buildIssuesReportMd } from "../dist/issues_report.js";
import { withSandboxHome } from "./fixtures.mjs";

const BASE_CHECK =
  /^Before filing or fixing a failure in code this change didn't touch, check whether the base already changed it: `git -C <worktree path> fetch origin <base>`, then `git -C <worktree path> log --oneline HEAD\.\.origin\/<base> -- <failing file>`\. If a commit there touches the file, rebase onto `origin\/<base>` and rerun before filing anything\. \(`<worktree path>` is `code\/<worktree>`, or `<worktree>` in a workspace created before the `code\/` folder\.\)$/m;

test("the issues guide checks the base branch's new commits before filing or fixing", async () => {
  await withSandboxHome(async () => {
    for (const id of ["github", "jira"]) {
      const md = buildIssuesReportMd("ws", "", trackerById(id));
      assert.match(md, BASE_CHECK, id);
      // It sits in "Bugs: new or existing?", before the "Not sure?" fallback.
      assert.ok(md.indexOf("Before filing or fixing a failure") < md.indexOf("Not sure?"), id);
    }
  });
});
