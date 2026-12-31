// SW-1718: the review bot graphify-labs posts a notice when its free reviews are used up. It asks for nothing.

import assert from "node:assert/strict";
import * as path from "node:path";
import { test } from "node:test";
import { claimCallbacks } from "../dist/pr_lifecycle.js";
import { pinWerkmeisterRoot } from "./fixtures.mjs";
import { clean, deps, icmWorkspace, prFile } from "./gate-helpers.mjs";

pinWerkmeisterRoot();

const NOTICE =
  "<!-- graphify-review-cap-notice:v1 -->\n**Free plan: 10/10 reviews used this month**";

/** The messages one watch pass sends for an open PR whose new comments, all from graphify-labs, are *bodies*. */
async function wakes(...bodies) {
  const ws = icmWorkspace({
    files: {
      app: prFile({
        status: "open",
        extra:
          'url: https://github.com/o/app/pull/9\nsession: s-1\nnotified_review: "2026-10-31T09:00:00Z"\n',
      }),
    },
  });
  const view = {
    state: "OPEN",
    number: 9,
    headRefOid: "1111111",
    baseRefName: "main",
    mergeable: "MERGEABLE",
    statusCheckRollup: [],
    reviews: [],
    comments: bodies.map((body, i) => ({
      id: `IC_${i}`,
      author: { login: "graphify-labs" },
      body,
      createdAt: `2026-10-31T10:0${i}:00Z`,
    })),
  };
  try {
    const d = deps([[/^gh pr view/, { stdout: JSON.stringify(view) }]]);
    const r = await claimCallbacks([ws], { desktop: false }, d, path.join(ws, "watch.lock"));
    return r.claimed.map((c) => c.message);
  } finally {
    clean(ws);
  }
}

test("a comment with graphify's quota marker wakes nothing (SW-1718)", async () => {
  assert.deepEqual(await wakes(NOTICE), []);
});

test("a real review comment from the same bot still wakes the session, without the notice (SW-1718)", async () => {
  // The last free review can carry the notice below its findings.
  for (const review of [
    "`parse` drops the last row",
    `\`parse\` drops the last row\n\n${NOTICE}`,
  ]) {
    const [message, ...rest] = await wakes(review, NOTICE);
    assert.deepEqual(rest, []);
    assert.match(message, /address the review.*graphify-labs: `parse` drops the last row/s);
    assert.equal(message.match(/graphify-labs:/g).length, 1, message);
  }
});
