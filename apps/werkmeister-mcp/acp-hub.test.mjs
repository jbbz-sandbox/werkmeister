// The daemon's ACP hub (spike): the relays post each session's latest line, and every
// open stream (the VS Code view) gets it pushed, after a snapshot of what it missed.

import assert from "node:assert/strict";
import { test } from "node:test";

import { activitiesOf, createAcpHub } from "./dist/acp_hub.js";

const act = (over = {}) => ({
  workspace: "sw-1",
  sessionId: "s1",
  kind: "tool",
  text: "Edit a.ts",
  at: 1,
  ...over,
});

test("a subscriber gets each published line, and none after it leaves", () => {
  const hub = createAcpHub();
  const got = [];
  const leave = hub.subscribe((a) => got.push(a.text));
  hub.publish(act());
  leave();
  hub.publish(act({ text: "Read b.ts" }));
  assert.deepEqual(got, ["Edit a.ts"]);
});

test("the snapshot holds the latest line per session, oldest first", () => {
  const hub = createAcpHub();
  hub.publish(act({ sessionId: "s1", text: "one", at: 1 }));
  hub.publish(act({ sessionId: "s2", text: "two", at: 2 }));
  hub.publish(act({ sessionId: "s1", text: "three", at: 3 }));
  assert.deepEqual(
    hub.snapshot().map((a) => a.text),
    ["two", "three"],
  );
});

test("the snapshot keeps at most `keep` sessions, dropping the stalest", () => {
  const hub = createAcpHub({ keep: 2 });
  for (const [i, id] of ["a", "b", "c"].entries()) hub.publish(act({ sessionId: id, at: i }));
  assert.deepEqual(
    hub.snapshot().map((a) => a.sessionId),
    ["b", "c"],
  );
});

test("a subscriber that throws does not stop the others", () => {
  const hub = createAcpHub();
  const got = [];
  hub.subscribe(() => {
    throw new Error("boom");
  });
  hub.subscribe((a) => got.push(a.text));
  hub.publish(act());
  assert.deepEqual(got, ["Edit a.ts"]);
});

test("activitiesOf keeps only well-formed lines from an untrusted body", () => {
  const body = {
    events: [
      act(),
      act({ kind: "rm -rf" }),
      act({ sessionId: 7 }),
      act({ workspace: null }),
      act({ text: "x".repeat(500) }),
      "nope",
    ],
  };
  const out = activitiesOf(body);
  assert.equal(out.length, 3);
  assert.equal(out[1].workspace, null);
  assert.equal(out[2].text.length, 120);
  assert.deepEqual(activitiesOf(null), []);
  assert.deepEqual(activitiesOf({ events: "x" }), []);
});
