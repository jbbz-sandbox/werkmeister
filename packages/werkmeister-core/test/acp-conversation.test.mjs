// SW-1644: the conversation of a relayed ACP session: how entries fold into a bounded history,
// and what the relay's reader copies out of the stream.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ACP_ID_MAX,
  ACP_OPTIONS_MAX,
  ACP_TEXT_MAX,
  ACP_TITLE_MAX,
  AcpHistory,
  acpEntryBytes,
} from "../dist/acp_conversation.js";
import { createAcpReader } from "../dist/acp_relay.js";

const entry = (over = {}) => ({
  workspace: "sw-1",
  sessionId: "s1",
  id: "m1",
  at: 1,
  type: "message",
  role: "assistant",
  text: "hi",
  ...over,
});

test("chunks of one message join; another id, role or session starts a new entry", () => {
  const h = new AcpHistory();
  h.add(entry({ text: "Hel" }));
  h.add(entry({ text: "lo" }));
  h.add(entry({ id: "m2", text: "two" }));
  h.add(entry({ id: "m2", role: "user", text: "three" }));
  h.add(entry({ id: "m2", role: "user", sessionId: "s2", text: "four" }));
  assert.deepEqual(
    h.entries.map((e) => e.text),
    ["Hello", "two", "three", "four"],
  );
});

test("a message past the entry limit carries on in a new entry with the same id", () => {
  const h = new AcpHistory();
  h.add(entry({ text: "a".repeat(ACP_TEXT_MAX) }));
  h.add(entry({ text: "b" }));
  assert.deepEqual(
    h.entries.map((e) => [e.id, e.text.length]),
    [
      ["m1", ACP_TEXT_MAX],
      ["m1", 1],
    ],
  );
});

test("a tool call is replaced in place, and only in its own session", () => {
  const h = new AcpHistory();
  const tool = (over) =>
    entry({ type: "tool", id: "t1", title: "Edit a.ts", text: undefined, ...over });
  h.add(tool({ status: "pending" }));
  h.add(entry({ text: "after" }));
  h.add(tool({ status: "completed" }));
  h.add(tool({ status: "failed", sessionId: "s2" }));
  assert.deepEqual(
    h.entries.map((e) => e.status ?? e.text),
    ["completed", "after", "failed"],
  );
});

test("a reset forgets its own session's entries, so a replayed tool call lands after it", () => {
  const h = new AcpHistory();
  const tool = entry({ type: "tool", id: "t1", title: "Edit a.ts", text: undefined });
  h.add(tool);
  h.add(entry({ text: "old" }));
  h.add(entry({ sessionId: "s2", text: "kept" }));
  h.add(entry({ type: "reset", id: "r1", text: undefined }));
  h.add(entry({ text: "replayed" }));
  h.add(tool);
  assert.deepEqual(
    h.entries.map((e) => e.text ?? e.type),
    ["kept", "replayed", "tool"],
  );
  assert.equal(
    h.bytes,
    h.entries.reduce((sum, e) => sum + acpEntryBytes(e), 0),
  );
});

test("past the limit the oldest entries go, and the size stays under it and exact", () => {
  const h = new AcpHistory(2000);
  for (let i = 0; i < 100; i++) {
    h.add(entry({ id: `m${i}`, text: `é${i}` }));
    h.add(entry({ id: `m${i}`, text: "+" }));
    assert.ok(h.bytes <= 2000);
  }
  assert.equal(h.entries.at(-1).text, "é99+");
  assert.ok(h.entries.length > 5 && h.entries.length < 100);
  assert.equal(
    h.bytes,
    h.entries.reduce((sum, e) => sum + acpEntryBytes(e), 0),
  );
});

const rpc = (msg) => JSON.stringify({ jsonrpc: "2.0", ...msg });
const update = (u) => rpc({ method: "session/update", params: { sessionId: "s1", update: u } });
const chunk = (text, over = {}) =>
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text }, ...over });
const prompt = (blocks) =>
  rpc({ id: 2, method: "session/prompt", params: { sessionId: "s1", prompt: blocks } });

function reader(opts = {}) {
  const sent = [];
  const lines = [];
  const r = createAcpReader({
    cwd: "/features/sw-1",
    now: () => 1000,
    workspaceOf: () => "sw-1",
    emit: (a) => lines.push(a),
    emitEntry: (e) => sent.push(e),
    ...opts,
  });
  return { r, sent, lines };
}
/** An entry without the fields every one has, or its id, which can be generated. */
const said = ({ workspace: _w, sessionId: _s, at: _a, id: _i, ...rest }) => rest;

test("a prompt and its reply are read whole, in the session's workspace", () => {
  const { r, sent } = reader();
  r.client(prompt([{ type: "text", text: "Fix it" }]));
  r.agent(chunk("On ", { messageId: "msg_1" }));
  r.agent(chunk("it.", { messageId: "msg_1" }));
  assert.deepEqual(sent.map(said), [
    { type: "message", role: "user", text: "Fix it" },
    { type: "message", role: "assistant", text: "On " },
    { type: "message", role: "assistant", text: "it." },
  ]);
  assert.deepEqual([sent[0].workspace, sent[0].sessionId, sent[0].at], ["sw-1", "s1", 1000]);
  assert.deepEqual([sent[1].id, sent[2].id], ["msg_1", "msg_1"]);
});

test("a long prompt is split into entries that share an id and lose nothing", () => {
  const { r, sent } = reader();
  const text = "x".repeat(ACP_TEXT_MAX * 2 + 5);
  r.client(prompt([{ type: "text", text }]));
  assert.equal(sent.length, 3);
  assert.equal(new Set(sent.map((e) => e.id)).size, 1);
  assert.equal(sent.map((e) => e.text).join(""), text);
});

test("without a messageId a reply is one message until something comes between; each prompt is its own", () => {
  const { r, sent } = reader();
  r.agent(chunk("a"));
  r.agent(chunk("b"));
  r.agent(update({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Read a.md" }));
  r.agent(chunk("c"));
  r.client(prompt([{ type: "text", text: "d" }]));
  r.agent(rpc({ id: 2, result: { stopReason: "end_turn" } }));
  r.client(prompt([{ type: "text", text: "e" }]));
  const [a, b, , c, d, , e] = sent.map((x) => x.id);
  assert.equal(a, b);
  assert.equal(new Set([a, c, d, e]).size, 4);
});

test("a tool call carries its id, title and state, and is sent only when one changes", () => {
  const { r, sent } = reader();
  const tool = (over) => r.agent(update({ toolCallId: "t1", ...over }));
  tool({ sessionUpdate: "tool_call", title: "Preparing file…", status: "pending" });
  tool({ sessionUpdate: "tool_call_update", title: "Write a.ts" });
  tool({ sessionUpdate: "tool_call_update", rawInput: {} });
  tool({ sessionUpdate: "tool_call_update", status: "someday" });
  tool({ sessionUpdate: "tool_call_update", status: "completed" });
  assert.ok(sent.every((e) => e.id === "t1"));
  assert.deepEqual(sent.map(said), [
    { type: "tool", title: "Preparing file…", status: "pending" },
    { type: "tool", title: "Write a.ts", status: "pending" },
    { type: "tool", title: "Write a.ts", status: "completed" },
  ]);
});

test("a permission request carries its options, then the answer under the same id", () => {
  const { r, sent } = reader();
  const options = [
    { optionId: "yes", name: "Allow", kind: "allow_once" },
    { optionId: "no", name: "Reject", kind: "reject_once" },
  ];
  const ask = (id) =>
    r.agent(
      rpc({
        id,
        method: "session/request_permission",
        params: { sessionId: "s1", toolCall: { toolCallId: "t1", title: "Run rm" }, options },
      }),
    );
  ask(7);
  r.client(rpc({ id: 7, result: { outcome: { outcome: "selected", optionId: "yes" } } }));
  ask(7);
  r.client(rpc({ id: 7, result: { outcome: { outcome: "cancelled" } } }));
  ask(8);
  r.client(rpc({ id: 8, error: { code: -32603, message: "no" } }));
  const asked = { type: "permission", toolCallId: "t1", title: "Run rm", options };
  assert.deepEqual(sent.map(said), [
    asked,
    { ...asked, outcome: { outcome: "selected", optionId: "yes" } },
    asked,
    { ...asked, outcome: { outcome: "cancelled" } },
    asked,
    { ...asked, outcome: { outcome: "cancelled" } },
  ]);
  assert.equal(sent[0].id, sent[1].id);
  assert.notEqual(sent[0].id, sent[2].id);
});

test("a permission request the agent withdraws is closed once, whether or not the client answers", () => {
  const { r, sent } = reader();
  r.agent(
    rpc({
      id: 7,
      method: "session/request_permission",
      params: { sessionId: "s1", toolCall: { title: "Run rm" }, options: [] },
    }),
  );
  r.agent(rpc({ method: "$/cancel_request", params: { requestId: 7 } }));
  const asked = { type: "permission", title: "Run rm", options: [] };
  const closed = [asked, { ...asked, outcome: { outcome: "cancelled" } }];
  assert.deepEqual(sent.map(said), closed);
  r.client(rpc({ id: 7, error: { code: -32800, message: "Request cancelled" } }));
  assert.deepEqual(sent.map(said), closed);
});

test("a permission request with no title takes its tool call's", () => {
  const { r, sent } = reader();
  r.agent(update({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Run npm test" }));
  r.agent(
    rpc({
      id: 7,
      method: "session/request_permission",
      params: { sessionId: "s1", toolCall: { toolCallId: "t1" }, options: [] },
    }),
  );
  assert.equal(sent[1].title, "Run npm test");
});

test("long titles, ids and option lists are cut to what the daemon accepts, never dropped by it", () => {
  const { r, sent } = reader();
  const long = "x".repeat(ACP_TITLE_MAX * 2);
  r.agent(update({ sessionUpdate: "tool_call", toolCallId: long, title: long }));
  r.agent(update({ sessionUpdate: "tool_call", toolCallId: "t2" }));
  r.agent(update({ sessionUpdate: "tool_call", title: "no id" }));
  const options = Array(ACP_OPTIONS_MAX * 2).fill({ optionId: long, name: long, kind: long });
  const ask = (id, toolCall) =>
    r.agent(
      rpc({
        id,
        method: "session/request_permission",
        params: { sessionId: "s1", toolCall, options },
      }),
    );
  ask(7, { toolCallId: long, title: long });
  ask(8, {});
  r.client(rpc({ id: 99, result: {} }));
  assert.equal(sent.length, 4);
  const [tool, untitled, asked, bare] = sent;
  assert.deepEqual([tool.id.length, tool.title.length], [ACP_ID_MAX, ACP_TITLE_MAX]);
  assert.equal(untitled.title, "Using a tool");
  assert.deepEqual([asked.toolCallId.length, asked.title.length], [ACP_ID_MAX, ACP_TITLE_MAX]);
  assert.equal(asked.options.length, ACP_OPTIONS_MAX);
  assert.ok(Object.values(asked.options[0]).every((v) => v.length === ACP_ID_MAX));
  assert.equal(bare.title, "a permission");
});

test("tool input and output, thinking, images and embedded files never leave the reader", () => {
  const { r, sent } = reader();
  const secret = "SECRET";
  r.client(
    prompt([
      { type: "text", text: "look" },
      { type: "image", data: secret, mimeType: "image/png", uri: `data:${secret}` },
      { type: "resource", resource: { uri: "file:///a.md", text: secret } },
      { type: "resource_link", name: "notes.md", uri: "file:///notes.md" },
    ]),
  );
  r.agent(
    update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: secret } }),
  );
  r.agent(
    update({
      sessionUpdate: "tool_call",
      toolCallId: "t1",
      title: "Write a.ts",
      status: "completed",
      rawInput: { content: secret },
      rawOutput: secret,
      content: [{ type: "diff", path: "a.ts", oldText: null, newText: secret }],
      _meta: { x: secret },
    }),
  );
  r.agent(rpc({ method: "auth/status_update", params: { sessionId: "s1", email: secret } }));
  assert.equal(sent.length, 2);
  assert.equal(sent[0].text, "look\n[image]\n[resource file:///a.md]\n[resource_link notes.md]");
  assert.ok(!JSON.stringify(sent).includes(secret));
});

test("a loaded session resets, then its replay is read once; a live echo of a prompt is not", () => {
  const { r, sent } = reader();
  const user = (text) =>
    update({ sessionUpdate: "user_message_chunk", content: { type: "text", text } });
  const tool = update({
    sessionUpdate: "tool_call",
    toolCallId: "t1",
    title: "Read a.md",
    status: "completed",
  });
  r.agent(tool);
  r.client(rpc({ id: 5, method: "session/load", params: { sessionId: "s1", cwd: "/x" } }));
  r.agent(user("old prompt"));
  r.agent(tool);
  r.agent(rpc({ id: 5, result: {} }));
  r.client(prompt([{ type: "text", text: "new" }]));
  r.agent(user("new"));
  assert.deepEqual(
    sent.map((e) => e.text ?? e.type),
    ["tool", "reset", "old prompt", "tool", "turn-end", "new"],
  );
});

test("a turn ends as finished, cancelled or failed, by the prompt's own answer", () => {
  const { r, sent } = reader();
  const ask = (id, answer) => {
    r.client(rpc({ id, method: "session/prompt", params: { sessionId: "s1", prompt: [] } }));
    r.agent(rpc({ id: 99, result: { stopReason: "end_turn" } }));
    r.agent(rpc({ id, ...answer }));
  };
  ask(3, { result: { stopReason: "end_turn" } });
  ask(4, { result: { stopReason: "cancelled" } });
  ask(5, { error: { code: -32000, message: "boom" } });
  assert.deepEqual(sent.map(said), [
    { type: "turn-end", reason: "finished" },
    { type: "turn-end", reason: "cancelled" },
    { type: "turn-end", reason: "failed" },
  ]);
  assert.equal(new Set(sent.map((e) => e.id)).size, 3);
});

const ask = (r, id, text, sessionId = "s1") =>
  r.client(
    rpc({ id, method: "session/prompt", params: { sessionId, prompt: [{ type: "text", text }] } }),
  );
const answer = (r, id, stopReason = "end_turn") => r.agent(rpc({ id, result: { stopReason } }));
const told = (sent) =>
  sent.map((e) => `${e.sessionId} ${e.text ?? e.reason ?? `${e.id} ${e.status}`}`);

test("a prompt sent while another runs waits for its turn, so the first one's updates stay in the first", () => {
  const { r, sent } = reader();
  const tool = (status) =>
    r.agent(
      update({ sessionUpdate: "tool_call_update", toolCallId: "t1", title: "npm test", status }),
    );
  ask(r, 3, "first");
  tool("pending");
  ask(r, 4, "second");
  ask(r, 5, "other", "s2");
  tool("completed");
  r.agent(chunk("done"));
  answer(r, 3, "cancelled");
  r.agent(chunk("yes"));
  answer(r, 4);
  assert.deepEqual(told(sent), [
    "s1 first",
    "s1 t1 pending",
    "s2 other",
    "s1 t1 completed",
    "s1 done",
    "s1 cancelled",
    "s1 second",
    "s1 yes",
    "s1 finished",
  ]);
});

test("a waiting prompt answered first, or left when the agent goes, still gets its own turn", () => {
  const { r, sent } = reader();
  ask(r, 3, "first");
  ask(r, 4, "second");
  ask(r, 5, "third");
  answer(r, 4);
  assert.deepEqual(told(sent), ["s1 first"]);
  r.close();
  r.close();
  assert.deepEqual(told(sent), [
    "s1 first",
    "s1 cancelled",
    "s1 second",
    "s1 finished",
    "s1 third",
    "s1 cancelled",
  ]);
});

test("an id used again while its first prompt waits ends the later prompt", () => {
  const { r, sent } = reader();
  ask(r, 3, "first");
  ask(r, 4, "second");
  answer(r, 4);
  ask(r, 4, "third");
  answer(r, 4, "cancelled");
  answer(r, 3);
  assert.deepEqual(told(sent), [
    "s1 first",
    "s1 finished",
    "s1 second",
    "s1 finished",
    "s1 third",
    "s1 cancelled",
  ]);
});

test("loading a session drops its waiting prompts, so the next prompt is shown at once", () => {
  const { r, sent } = reader();
  ask(r, 3, "never answered");
  ask(r, 4, "waiting");
  r.client(rpc({ id: 5, method: "session/load", params: { sessionId: "s1", cwd: "/x" } }));
  answer(r, 3);
  r.agent(rpc({ id: 5, result: {} }));
  ask(r, 6, "next");
  answer(r, 6);
  assert.deepEqual(
    sent.map((e) => e.text ?? e.reason ?? e.type),
    ["never answered", "reset", "finished", "next", "finished"],
  );
});

test("a session/load that fails ends its replay as failed", () => {
  const { r, sent } = reader();
  r.client(rpc({ id: 5, method: "session/load", params: { sessionId: "s1", cwd: "/x" } }));
  r.agent(rpc({ id: 5, error: { code: -32002, message: "no such session" } }));
  assert.deepEqual(
    sent.map((e) => e.reason ?? e.type),
    ["reset", "failed"],
  );
});

test("close() ends a prompt and a load that are still waiting, once", () => {
  const { r, sent } = reader();
  r.client(rpc({ id: 3, method: "session/prompt", params: { sessionId: "s1", prompt: [] } }));
  r.client(rpc({ id: 4, method: "session/load", params: { sessionId: "s2", cwd: "/x" } }));
  r.close();
  r.close();
  assert.deepEqual(
    sent.filter((e) => e.type === "turn-end").map((e) => [e.sessionId, e.reason]),
    [
      ["s1", "cancelled"],
      ["s2", "cancelled"],
    ],
  );
});

test("no entries outside a workspace or without emitEntry, and the activity lines are the same", () => {
  const drive = ({ r, sent, lines }) => {
    r.client(prompt([{ type: "text", text: "hi" }]));
    r.agent(chunk("hello"));
    r.agent(update({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Edit a.ts" }));
    r.agent(rpc({ id: 2, result: { stopReason: "end_turn" } }));
    return { sent, lines: lines.map((a) => [a.kind, a.text]) };
  };
  const on = drive(reader());
  assert.equal(on.sent.length, 4);
  assert.deepEqual(on.lines, [
    ["prompt", "Working on a prompt"],
    ["message", "Writing a reply"],
    ["tool", "Edit a.ts"],
    ["turn-end", "Finished its turn"],
  ]);
  for (const opts of [{ emitEntry: undefined }, { workspaceOf: () => null }]) {
    const off = drive(reader(opts));
    assert.deepEqual(off.sent, []);
    assert.deepEqual(off.lines, on.lines);
  }
});
