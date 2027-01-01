// SW-1645: what each relayed entry does to an AHP chat, through the SDK's own reducer, and to the
// session's line in the list.

import assert from "node:assert/strict";
import { test } from "node:test";

import { ChatInputResponseKind, chatReducer, SessionStatus } from "@microsoft/agent-host-protocol";

import { actionsFor } from "./dist/ahp_chat.js";
import { statusOf, titleOf, track } from "./dist/ahp_session.js";

const base = { workspace: "a", sessionId: "s", at: 1000 };
const ask = (text, id = "p1") => ({ ...base, id, type: "message", role: "user", text });
const end = (reason) => ({ ...base, id: "e", at: 3000, type: "turn-end", reason });
const tool = (status) => ({ ...base, id: "t", type: "tool", title: "npm test", status });
const permission = (outcome) => ({
  ...base,
  id: "q",
  type: "permission",
  title: "npm test",
  options: [
    { optionId: "y", name: "Yes", kind: "allow_once" },
    { optionId: "n", name: "No", kind: "reject_once" },
    { optionId: "odd", name: "Hm" },
  ],
  ...(outcome && { outcome }),
});

const chat = (...entries) =>
  entries.reduce((state, e) => actionsFor(state, e).reduce((s, a) => chatReducer(s, a), state), {
    resource: "ahp-chat:/x",
    title: "",
    status: SessionStatus.Idle,
    modifiedAt: "",
    turns: [],
  });
const session = (...entries) => {
  const rec = { workspace: "a", asking: new Set(), turn: "running" };
  for (const e of entries) track(rec, e);
  return rec;
};

test("a prompt that arrives in pieces is one turn with all of its text", () => {
  const { turns, activeTurn } = chat(ask("one "), ask("two "), ask("three"));
  assert.equal(turns.length, 0);
  assert.equal(activeTurn.message.text, "one two three");
});

test("a turn ends as complete, cancelled or error, with its length", () => {
  for (const [reason, state] of [
    ["finished", "complete"],
    ["cancelled", "cancelled"],
    ["failed", "error"],
  ]) {
    const { turns, activeTurn } = chat(ask("go"), end(reason));
    assert.equal(activeTurn, undefined, reason);
    assert.equal(turns[0].state, state);
    assert.equal(turns[0].duration, 2000, reason);
  }
  const [{ responseParts }] = chat(ask("go"), end("failed")).turns;
  assert.equal(responseParts.at(-1).error.message, "The turn failed");
});

test("a tool call completes as a success or a failure", () => {
  for (const [status, success] of [
    ["completed", true],
    ["failed", false],
  ]) {
    const [part] = chat(ask("go"), tool("pending"), tool(status)).activeTurn.responseParts;
    assert.equal(part.toolCall.status, "completed");
    assert.equal(part.toolCall.success, success, status);
  }
});

test("a permission is accepted only by an allow option, and declined or cancelled otherwise", () => {
  const picked = (optionId) => ({ outcome: "selected", optionId });
  for (const [outcome, response] of [
    [undefined, undefined],
    [picked("y"), ChatInputResponseKind.Accept],
    [picked("n"), ChatInputResponseKind.Decline],
    [picked("odd"), ChatInputResponseKind.Decline],
    [picked("unknown"), ChatInputResponseKind.Decline],
    [{ outcome: "cancelled" }, ChatInputResponseKind.Cancel],
  ]) {
    const entries = [ask("go"), permission(), ...(outcome ? [permission(outcome)] : [])];
    const parts = chat(...entries).activeTurn.responseParts;
    assert.equal(parts.length, 1);
    assert.equal(parts[0].request.message, "Permission needed: npm test");
    assert.equal(parts[0].response, response, JSON.stringify(outcome));
    const waiting = outcome ? SessionStatus.InProgress : SessionStatus.InputNeeded;
    assert.equal(statusOf(session(...entries)), waiting);
  }
});

test("a permission that arrives after its turn ended asks for nothing", () => {
  const entries = [ask("go"), end("finished"), permission()];
  assert.equal(chat(...entries).activeTurn, undefined);
  const rec = session(...entries);
  assert.equal(statusOf(rec), SessionStatus.Idle);
  track(rec, ask("next", "p2"));
  assert.equal(statusOf(rec), SessionStatus.InProgress);
});

test("the title is the first line that is not blank, cut at 80, and only of the first prompt", () => {
  assert.equal(titleOf(session()), "a");
  assert.equal(titleOf(session(ask("\n  \n  fix it \nplease"), ask("other", "p2"))), "a · fix it");
  assert.equal(titleOf(session(ask("fix "), ask("the bug"))), "a · fix the bug");
  const long = titleOf(session(ask("x".repeat(5000)), ask("y".repeat(5000))));
  assert.equal(long.length, 80);
  assert.ok(long.endsWith("x…"));
  const rec = session(ask("x".repeat(5000)), ask("y".repeat(5000)));
  assert.equal(rec.prompt.text.length, 1000);
});
