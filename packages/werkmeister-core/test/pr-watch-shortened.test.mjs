// SW-1691: `pr watch` cut a review to 5 lines of 200 characters and didn't say so, so a session missed its findings.

import assert from "node:assert/strict";
import * as path from "node:path";
import { test } from "node:test";

import { claimCallbacks } from "../dist/pr_lifecycle.js";
import { clean, deps, icmWorkspace, prFile } from "./gate-helpers.mjs";

const URL9 = "https://github.com/o/app/pull/9";

/** The message `pr watch` wakes the session with for these comments on its open PR. */
async function wake({ reviews = [], comments = [], inline = [] }) {
  const extra = `url: ${URL9}\nsession: s-1\nnotified_review: "2026-10-31T09:00:00Z"\n`;
  const ws = icmWorkspace({ files: { app: prFile({ status: "open", extra }) } });
  try {
    const view = {
      state: "OPEN",
      number: 9,
      headRefOid: "1111111",
      baseRefName: "main",
      mergeable: "MERGEABLE",
      statusCheckRollup: [],
      reviews,
      comments,
    };
    const d = deps([
      [/^gh pr view/, { stdout: JSON.stringify(view) }],
      [/^gh api repos\/o\/app\/pulls\/9\/comments/, { stdout: JSON.stringify(inline) }],
    ]);
    const r = await claimCallbacks([ws], { desktop: false }, d, path.join(ws, "watch.lock"));
    assert.equal(r.claimed.length, 1, r.lines.join("\n"));
    return r.claimed[0].message;
  } finally {
    clean(ws);
  }
}

const at = "2026-10-31T10:00:00Z";
const KINDS = {
  review: {
    of: (body) => ({
      reviews: [
        { id: "PRR_a1", author: { login: "ann" }, state: "COMMENTED", body, submittedAt: at },
      ],
    }),
    command: `gh pr view ${URL9} --json reviews --jq '.reviews[] | select(.id == "PRR_a1") | .body'`,
  },
  "PR comment": {
    of: (body) => ({
      comments: [{ id: "IC_b2", author: { login: "ann" }, body, createdAt: at }],
    }),
    command: `gh pr view ${URL9} --json comments --jq '.comments[] | select(.id == "IC_b2") | .body'`,
  },
  "inline comment": {
    of: (body) => ({
      inline: [{ id: 77, user: { login: "ann" }, body, path: "a.ts", line: 3, created_at: at }],
    }),
    command: "gh api repos/o/app/pulls/comments/77 --jq .body",
  },
};
const CUT = {
  "by line count": ["one", "two", "three", "four", "five", "## Missing tests"].join("\n"),
  "by line length": `${"x".repeat(200)} and a missing test`,
};

for (const [kind, { of, command }] of Object.entries(KINDS)) {
  for (const [how, body] of Object.entries(CUT))
    test(`a ${kind} cut ${how} says so and names the command that prints it all (SW-1691)`, async () => {
      const message = await wake(of(body));
      assert.doesNotMatch(message, /[Mm]issing test/, "it was cut");
      assert.ok(message.includes(`(shortened; the full comment: ${command})`), message);
    });

  test(`a ${kind} that is not cut carries no such note (SW-1691)`, async () => {
    const body = ["one", "two", "three", "four", "y".repeat(200)].join("\n");
    const message = await wake(of(`${body}\n`));
    assert.match(message, /y{200}/);
    assert.doesNotMatch(message, /shortened/);
  });
}
