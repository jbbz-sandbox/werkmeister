// The daemon's ACP hub (spike): the relays post each session's latest line, and every
// open stream (the VS Code view) gets it pushed, after a snapshot of what it missed.

import assert from "node:assert/strict";
import { test } from "node:test";

import { activitiesOf, createAcpHub, entriesOf } from "./dist/acp_hub.js";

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

// SW-1644: the conversation, beside the latest line.
const said = (over = {}) => ({
  workspace: "sw-1",
  sessionId: "s1",
  id: "m1",
  at: 1,
  type: "message",
  role: "user",
  text: "hi",
  ...over,
});

test("past the total, the quietest session's history goes and its activity line stays", () => {
  const hub = createAcpHub({ totalBytes: 5000 });
  const text = "x".repeat(1500);
  for (const s of ["a", "b", "c"]) hub.publish(act({ sessionId: s }));
  for (const s of ["a", "b", "a", "c"]) hub.publishEntry(said({ sessionId: s, id: `${s}1`, text }));
  assert.deepEqual(
    hub.conversations().map((c) => c.sessionId),
    ["a", "c"],
  );
  assert.equal(hub.snapshot().length, 3);
  // The freed room is counted as freed: a small session still fits beside them.
  hub.publishEntry(said({ sessionId: "d", text: "small" }));
  assert.equal(hub.conversations().length, 3);
});

test("one session's history stops at 512 kB, keeping the newest", () => {
  const hub = createAcpHub();
  for (let i = 0; i < 100; i++) hub.publishEntry(said({ id: `m${i}`, text: "x".repeat(8000) }));
  const [{ entries }] = hub.conversations();
  assert.ok(Buffer.byteLength(JSON.stringify(entries)) <= 513 * 1024);
  assert.ok(entries.length > 60);
  assert.equal(entries.at(-1).id, "m99");
});

test("the same session id in two workspaces is two histories, and a reset clears only its own", () => {
  const hub = createAcpHub();
  hub.publishEntry(said({ text: "mine" }));
  hub.publishEntry(said({ workspace: "sw-2", text: "theirs" }));
  assert.deepEqual(
    hub.conversations().map((c) => [c.workspace, c.entries[0].text]),
    [
      ["sw-1", "mine"],
      ["sw-2", "theirs"],
    ],
  );
  hub.publishEntry({ workspace: "sw-2", sessionId: "s1", id: "r", at: 2, type: "reset" });
  assert.deepEqual(
    hub.conversations().map((c) => c.workspace),
    ["sw-1"],
  );
});

test("entry subscribers get each entry as posted; activity subscribers get none", () => {
  const hub = createAcpHub();
  const entries = [];
  const lines = [];
  hub.subscribe((a) => lines.push(a));
  const leave = hub.subscribeEntries((e) => entries.push(e.text));
  hub.publishEntry(said({ text: "a" }));
  hub.publishEntry(said({ text: "b" }));
  leave();
  hub.publishEntry(said({ text: "c" }));
  assert.deepEqual(entries, ["a", "b"]);
  assert.deepEqual(lines, []);
});

test("the hub keeps a turn's end, and entriesOf drops one with an unknown reason", () => {
  const end = (reason) => ({
    workspace: "sw-1",
    sessionId: "s1",
    id: "e",
    at: 2,
    type: "turn-end",
    reason,
  });
  const out = entriesOf({ entries: [end("failed"), end("bored")] });
  assert.deepEqual(out, [end("failed")]);
  const hub = createAcpHub();
  hub.publishEntry(said());
  hub.publishEntry(out[0]);
  assert.deepEqual(
    hub.conversations()[0].entries.map((e) => e.type),
    ["message", "turn-end"],
  );
});

test("entriesOf keeps only well-formed entries from an untrusted body, without unknown fields", () => {
  const permission = {
    ...said(),
    type: "permission",
    role: undefined,
    text: undefined,
    title: "Run rm",
    options: [{ optionId: "y", name: "Yes", kind: "allow_once" }],
    outcome: { outcome: "selected", optionId: "y" },
  };
  const out = entriesOf({
    entries: [
      said({ extra: "dropped" }),
      permission,
      said({ workspace: null }),
      said({ text: "x".repeat(8193) }),
      said({ role: "system" }),
      said({ type: "tool", title: "Edit", status: "someday" }),
      { ...permission, options: Array(21).fill(permission.options[0]) },
      said({ at: "now" }),
      "nope",
    ],
  });
  assert.deepEqual(
    out.map((e) => e.type),
    ["message", "permission"],
  );
  assert.ok(!("extra" in out[0]));
  assert.deepEqual(out[1].outcome, { outcome: "selected", optionId: "y" });
  assert.deepEqual(entriesOf(null), []);
  assert.deepEqual(entriesOf({ entries: "x" }), []);
});
