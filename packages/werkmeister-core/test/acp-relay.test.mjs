// The ACP relay (spike): it sits between an ACP client (Zed, Multicoder) and an ACP agent
// (claude-agent-acp), passes every byte through untouched, and reads a copy of the stream
// for one-line activity the daemon pushes to the UIs.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";

import { createAcpReader, runAcpRelay, splitLines } from "../dist/acp_relay.js";

const rpc = (msg) => JSON.stringify({ jsonrpc: "2.0", ...msg });

function reader(opts = {}) {
  const seen = [];
  const r = createAcpReader({
    cwd: "/features/sw-1240",
    now: () => 1000,
    workspaceOf: (dir) => path.basename(dir),
    emit: (a) => seen.push(a),
    ...opts,
  });
  return { r, seen };
}

/** Opens session `s1` in *cwd* the way a client does: session/new, then the agent's answer. */
function open(r, cwd = "/features/sw-1240") {
  r.client(rpc({ id: 1, method: "session/new", params: { cwd, mcpServers: [] } }));
  r.agent(rpc({ id: 1, result: { sessionId: "s1" } }));
}

const update = (u) => rpc({ method: "session/update", params: { sessionId: "s1", update: u } });

test("a tool call reads as its title, in the session's workspace", () => {
  const { r, seen } = reader();
  open(r, "/features/sw-1300/repo");
  r.agent(
    update({
      sessionUpdate: "tool_call",
      toolCallId: "t1",
      title: "Edit src/a.ts",
      status: "pending",
    }),
  );
  assert.deepEqual(seen, [
    { workspace: "repo", sessionId: "s1", kind: "tool", text: "Edit src/a.ts", at: 1000 },
  ]);
});

test("a failed tool call names the title its tool_call gave", () => {
  const { r, seen } = reader();
  open(r);
  r.agent(update({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Run npm test" }));
  r.agent(update({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" }));
  r.agent(update({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "failed" }));
  assert.deepEqual(
    seen.map((a) => a.text),
    ["Run npm test", "Failed: Run npm test"],
  );
});

test("a tool call update with a new title reads as that title, as claude-agent-acp refines it", () => {
  const { r, seen } = reader();
  open(r);
  // The adapter sends the tool_call while its input still streams, then the command once known.
  r.agent(update({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Terminal" }));
  r.agent(update({ sessionUpdate: "tool_call_update", toolCallId: "t1", title: "npm test" }));
  r.agent(update({ sessionUpdate: "tool_call_update", toolCallId: "t1", title: "npm test" }));
  r.agent(update({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "failed" }));
  assert.deepEqual(
    seen.map((a) => a.text),
    ["Terminal", "npm test", "Failed: npm test"],
  );
});

test("a plan reads as done of total, with the step in progress", () => {
  const { r, seen } = reader();
  open(r);
  r.agent(
    update({
      sessionUpdate: "plan",
      entries: [
        { content: "Read the spec", status: "completed", priority: "high" },
        { content: "Write the test", status: "in_progress", priority: "high" },
        { content: "Make it pass", status: "pending", priority: "high" },
      ],
    }),
  );
  assert.equal(seen[0].kind, "plan");
  assert.equal(seen[0].text, "Plan 1 of 3 · Write the test");
});

test("a stream of message chunks reads once, not once per chunk", () => {
  const { r, seen } = reader();
  open(r);
  for (const t of ["Hel", "lo", "!"])
    r.agent(update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: t } }));
  r.agent(update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hm" } }));
  assert.deepEqual(
    seen.map((a) => [a.kind, a.text]),
    [
      ["message", "Writing a reply"],
      ["thinking", "Thinking"],
    ],
  );
});

test("a permission request is needs-you until the client answers it", () => {
  const { r, seen } = reader();
  open(r);
  r.agent(
    rpc({
      id: 7,
      method: "session/request_permission",
      params: {
        sessionId: "s1",
        toolCall: { toolCallId: "t2", title: "Run rm -rf build" },
        options: [],
      },
    }),
  );
  r.client(rpc({ id: 7, result: { outcome: { outcome: "selected", optionId: "allow" } } }));
  assert.deepEqual(
    seen.map((a) => [a.kind, a.text]),
    [
      ["needs-you", "Needs you: Run rm -rf build"],
      ["tool", "Permission answered"],
    ],
  );
});

test("a prompt turn starts as working and ends with its stop reason", () => {
  const { r, seen } = reader();
  open(r);
  r.client(rpc({ id: 2, method: "session/prompt", params: { sessionId: "s1", prompt: [] } }));
  r.agent(rpc({ id: 2, result: { stopReason: "end_turn" } }));
  r.client(rpc({ id: 3, method: "session/prompt", params: { sessionId: "s1", prompt: [] } }));
  r.agent(rpc({ id: 3, error: { code: -32603, message: "boom" } }));
  assert.deepEqual(
    seen.map((a) => [a.kind, a.text]),
    [
      ["prompt", "Working on a prompt"],
      ["turn-end", "Finished its turn"],
      ["prompt", "Working on a prompt"],
      ["turn-end", "Turn failed"],
    ],
  );
});

test("a loaded session takes the cwd its session/load names", () => {
  const { r, seen } = reader();
  r.client(
    rpc({
      id: 1,
      method: "session/load",
      params: { sessionId: "old", cwd: "/features/sw-9", mcpServers: [] },
    }),
  );
  r.agent(rpc({ id: 1, result: {} }));
  r.agent(
    rpc({
      method: "session/update",
      params: {
        sessionId: "old",
        update: { sessionUpdate: "tool_call", toolCallId: "x", title: "Read a.md" },
      },
    }),
  );
  assert.equal(seen[0].workspace, "sw-9");
});

test("lines that are not ACP, or not JSON, are ignored and never throw", () => {
  const { r, seen } = reader();
  r.agent("not json");
  r.agent("");
  r.client("[1,2]");
  r.agent(rpc({ method: "session/update", params: { sessionId: "s1", update: null } }));
  assert.deepEqual(seen, []);
});

test("a long title is cut to one line of at most 120 characters", () => {
  const { r, seen } = reader();
  open(r);
  r.agent(
    update({ sessionUpdate: "tool_call", toolCallId: "t", title: `Run\n${"x".repeat(300)}` }),
  );
  assert.ok(seen[0].text.length <= 120);
  assert.ok(!seen[0].text.includes("\n"));
  assert.ok(seen[0].text.startsWith("Run x"));
});

test("splitLines joins chunks split mid-line and drops the CR of a CRLF", () => {
  const lines = [];
  const feed = splitLines((l) => lines.push(l));
  feed(Buffer.from('{"a":'));
  feed(Buffer.from('1}\r\n{"b":2}\n{"c"'));
  feed(Buffer.from(":3}\n"));
  assert.deepEqual(lines, ['{"a":1}', '{"b":2}', '{"c":3}']);
});

test("runAcpRelay passes bytes both ways untouched and reports what it read", async () => {
  // A tiny ACP agent: answers session/new, sends one tool call, echoes the rest back.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-relay-"));
  const agent = path.join(dir, "agent.mjs");
  fs.writeFileSync(
    agent,
    `import * as readline from "node:readline";
const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
for await (const line of readline.createInterface({ input: process.stdin })) {
  const m = JSON.parse(line);
  if (m.method === "session/new") {
    out({ id: m.id, result: { sessionId: "s1" } });
    out({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "tool_call", toolCallId: "t", title: "Edit é.ts" } } });
  } else out({ id: m.id, result: { echo: m.params } });
}
`,
  );
  const input = new PassThrough();
  const output = new PassThrough();
  let written = "";
  output.on("data", (c) => {
    written += c.toString("utf8");
  });
  const seen = [];
  const done = runAcpRelay({
    command: process.execPath,
    args: [agent],
    cwd: dir,
    input,
    output,
    workspaceOf: () => "sw-1",
    emit: (a) => seen.push(a),
  });
  input.write(`${rpc({ id: 1, method: "session/new", params: { cwd: dir, mcpServers: [] } })}\n`);
  input.end(`${rpc({ id: 2, method: "x/echo", params: { s: "ünï" } })}\n`);
  assert.equal(await done, 0);
  const lines = written
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.deepEqual(lines[0], { jsonrpc: "2.0", id: 1, result: { sessionId: "s1" } });
  assert.equal(lines[1].params.update.title, "Edit é.ts");
  assert.deepEqual(lines[2].result, { echo: { s: "ünï" } });
  assert.deepEqual(
    seen.map((a) => [a.workspace, a.text]),
    [["sw-1", "Edit é.ts"]],
  );
});

test("an agent that exits mid-prompt ends the turn, and an emit that throws keeps the exit code", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-relay-"));
  const agent = path.join(dir, "agent.mjs");
  fs.writeFileSync(agent, `process.stdin.once("data", () => process.exit(3));\n`);
  const run = (emitEntry) => {
    const input = new PassThrough();
    const done = runAcpRelay({
      command: process.execPath,
      args: [agent],
      cwd: dir,
      input,
      output: new PassThrough(),
      workspaceOf: () => "sw-1",
      emit: () => {},
      emitEntry,
    });
    const params = { sessionId: "s1", prompt: [{ type: "text", text: "hi" }] };
    input.write(`${rpc({ id: 1, method: "session/prompt", params })}\n`);
    return done;
  };
  const sent = [];
  assert.equal(await run((e) => sent.push(e)), 3);
  assert.deepEqual(
    sent.map((e) => e.reason ?? e.text),
    ["hi", "cancelled"],
  );
  assert.equal(
    await run((e) => {
      if (e.type === "turn-end") throw new Error("boom");
    }),
    3,
  );
});

test("runAcpRelay exits 127 with a hint when the agent command is missing", async () => {
  const errors = [];
  const code = await runAcpRelay({
    command: "werkmeister-no-such-agent",
    args: [],
    cwd: os.tmpdir(),
    input: new PassThrough(),
    output: new PassThrough(),
    errorOut: { write: (s) => errors.push(String(s)) },
    emit: () => {},
  });
  assert.equal(code, 127);
  assert.match(errors.join(""), /werkmeister-no-such-agent/);
});

// A client that advertises `plan` gets plan_update / plan_removed instead of plan (protocol v1, Plan operations).

test("an item plan_update reads like a plan", () => {
  const { r, seen } = reader();
  open(r);
  r.agent(
    update({
      sessionUpdate: "plan_update",
      plan: {
        type: "items",
        planId: "p1",
        entries: [
          { content: "Read the spec", status: "completed", priority: "high" },
          { content: "Write the test", status: "in_progress", priority: "high" },
        ],
      },
    }),
  );
  assert.deepEqual([seen[0].kind, seen[0].text], ["plan", "Plan 1 of 2 · Write the test"]);
});

test("a markdown plan_update counts its checkboxes and names the next open one", () => {
  const { r, seen } = reader();
  open(r);
  const md = (content) =>
    update({ sessionUpdate: "plan_update", plan: { type: "markdown", planId: "p2", content } });
  r.agent(md("## Steps\n- [x] Refactor module\n* [X] Rename it\n- [ ] Add tests\n- [ ] Ship"));
  r.agent(md("Just prose, no boxes."));
  assert.deepEqual(
    seen.map((a) => a.text),
    ["Plan 2 of 4 · Add tests", "Updated its plan"],
  );
});

test("plan_removed reads only for a plan the agent sent", () => {
  const { r, seen } = reader();
  open(r);
  r.agent(update({ sessionUpdate: "plan_removed", planId: "never-sent" }));
  r.agent(
    update({
      sessionUpdate: "plan_update",
      plan: {
        type: "items",
        planId: "p1",
        entries: [{ content: "A", status: "pending", priority: "low" }],
      },
    }),
  );
  r.agent(update({ sessionUpdate: "plan_removed", planId: "p1" }));
  r.agent(update({ sessionUpdate: "plan_removed", planId: "p1" }));
  assert.deepEqual(
    seen.map((a) => a.text),
    ["Plan 0 of 1", "Dropped its plan"],
  );
});
