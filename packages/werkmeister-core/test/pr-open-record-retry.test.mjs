// SW-1377: `pr open` opened the code PR, then its record-branch push failed once ("Could not read from
// remote repository") with no retry, three times in one day; a later push with no change succeeded.
// `commitRecord` is the record branch's commit-and-push: here a fake remote that fails, then succeeds.

import assert from "node:assert/strict";
import { test } from "node:test";

import { clean, DIFF_API, deps, icmWorkspace, open } from "./gate-helpers.mjs";

const FAIL = {
  ok: false,
  message: "demo: push failed — fatal: Could not read from remote repository.",
};

function opening(outcomes) {
  const pushes = [];
  const slept = [];
  const d = deps([DIFF_API, [/^gh pr create/, { stdout: "https://github.com/o/app/pull/9\n" }]], {
    tracker: { fetchIssue: async () => null, updateIssue: async () => {} },
    commitRecord: async (_ws, msg) => {
      pushes.push(msg);
      return outcomes[Math.min(pushes.length, outcomes.length) - 1];
    },
    sleep: async (ms) => slept.push(ms),
  });
  return { d, pushes, slept };
}

test("a record push that fails once is retried once after a wait, and its success is reported", async () => {
  const ws = icmWorkspace();
  try {
    const { d, pushes, slept } = opening([FAIL, { ok: true, message: "demo: pushed u/demo" }]);
    const r = await open(ws, d);
    assert.ok(r.ok, r.lines.join("\n"));
    assert.deepEqual(pushes, ["chore: record opened PR(s)", "chore: record opened PR(s)"]);
    assert.ok(slept.includes(10_000), "it waits the code push's first retry step (SW-410)");
    const out = r.lines.join("\n");
    assert.match(out, /demo: pushed u\/demo/);
    assert.doesNotMatch(out, /Could not read from remote/);
  } finally {
    clean(ws);
  }
});

test("a record push that fails twice says close-out pushes it, and the PR still opened", async () => {
  const ws = icmWorkspace();
  try {
    const { d, pushes } = opening([FAIL]);
    const r = await open(ws, d);
    assert.ok(r.ok, r.lines.join("\n"));
    assert.equal(pushes.length, 2, "one retry, no more");
    const out = r.lines.join("\n");
    assert.match(out, /pull\/9/);
    assert.match(out, /Could not read from remote repository\.\n.*close-out/);
  } finally {
    clean(ws);
  }
});

test("a rejected record push is not retried and says nothing of close-out: it would be rejected there too", async () => {
  const ws = icmWorkspace();
  try {
    const rejected = {
      ok: false,
      message: "demo: push failed — ! [rejected] u/demo -> u/demo (fetch first)",
    };
    const { d, pushes } = opening([rejected]);
    const r = await open(ws, d);
    assert.equal(pushes.length, 1);
    const out = r.lines.join("\n");
    assert.match(out, /\[rejected\]/, "the failing path ran");
    assert.doesNotMatch(out, /close-out/);
  } finally {
    clean(ws);
  }
});
