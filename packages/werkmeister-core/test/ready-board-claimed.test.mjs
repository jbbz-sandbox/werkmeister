// SW-1323: on a GitHub Projects board, a claim (workspace create) adds the `status: in progress` label
// but leaves the card in the ready column. The board's items carry their labels, so `issue ready`
// leaves the claimed issue out, as it does with no board (SW-1320). The board is a fake gh.

import assert from "node:assert/strict";
import { test } from "node:test";
import { issuePosition, resolveIssueStatuses } from "../dist/issue_status.js";
import { githubTracker } from "../dist/issue_trackers/github.js";
import { withFakeGh, withSandboxHome } from "./fixtures.mjs";

// What `gh project item-list --format json` prints (checked against gh 2.102.0): a top-level
// `labels` string array, absent when the issue has none.
const item = (number, labels) => ({
  status: "Ready",
  ...(labels ? { labels } : {}),
  content: {
    type: "Issue",
    number,
    repository: "acme/web",
    title: `t ${number}`,
    url: `https://github.com/acme/web/issues/${number}`,
  },
});

test("GitHub board: a ready card claimed on another machine keeps its labels and leaves the ready list", () =>
  withSandboxHome(() =>
    withFakeGh({ items: [item(9, ["bug", "status: in progress"]), item(2)] }, async () => {
      const ready = await githubTracker({ org: "acme" }).listReady({ id: "3", ready: "Ready" });
      assert.deepEqual(
        ready.map((i) => [i.ref, i.labels]),
        [
          ["acme/web#9", ["bug", "status: in progress"]],
          ["acme/web#2", []],
        ],
      );
      // `issue ready`'s filter, with GitHub's default statuses.
      const statuses = resolveIssueStatuses({}, "github");
      assert.deepEqual(
        ready.filter((i) => issuePosition(i, statuses) === 0).map((i) => i.ref),
        ["acme/web#2"],
      );
    }),
  ));
