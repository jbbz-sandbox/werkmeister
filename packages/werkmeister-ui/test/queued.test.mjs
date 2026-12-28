// SW-1507: a PR in the merge queue reads Queued, and Open again once it is out.
import assert from "node:assert/strict";
import { test } from "node:test";
import { displayModel } from "../dist/display-model.js";

const ws = {
  state: "up",
  running: 1,
  total: 1,
  services: [],
  stage: null,
  phase: null,
  autonomous: false,
  lastActivity: null,
};
const chip = (over) =>
  displayModel(ws, {
    prs: [
      {
        url: "https://github.com/o/app/pull/1",
        state: "OPEN",
        ci: null,
        failingChecks: 0,
        ...over,
      },
    ],
  }).prs[0].state;

test("the PR chip in the queue, out of it, as a draft and once merged", () => {
  assert.deepEqual(chip({ queuePosition: 2 }), { text: "Queued", tone: "warn", dashed: false });
  assert.deepEqual(chip({}), { text: "Open", tone: "ok", dashed: false });
  assert.equal(chip({ queuePosition: 2, draft: true }).text, "Draft");
  assert.equal(chip({ queuePosition: 1, state: "MERGED" }).text, "Merged");
});
