// SW-1758: a turn driven from remote control sends no session/prompt and gets no answer. The message
// shapes are claude-agent-acp 0.118.1's: the remote message as user_message_chunk, then the reply, then
// a usage_update, which carries `cost` only when it reports a finished turn.

import assert from "node:assert/strict";
import { test } from "node:test";
import { createAcpReader } from "../dist/acp_relay.js";

const rpc = (msg) => JSON.stringify({ jsonrpc: "2.0", ...msg });
const update = (u) => rpc({ method: "session/update", params: { sessionId: "s1", update: u } });
const chunk = (role, text) =>
  update({ sessionUpdate: `${role}_message_chunk`, content: { type: "text", text } });
const usage = (more = {}) =>
  update({ sessionUpdate: "usage_update", used: 1200, size: 200000, ...more });
const TURN_OVER = usage({
  cost: { amount: 0.02, currency: "USD" },
  _meta: { "_claude/model": "claude-opus-5-6" },
});

function reader() {
  const seen = [];
  const r = createAcpReader({
    cwd: "/features/ws",
    workspaceOf: () => "ws",
    emit: (a) => seen.push([a.kind, a.text]),
  });
  return { r, seen };
}

const WORKING = ["prompt", "Working on a prompt"];
const WRITING = ["message", "Writing a reply"];
const FINISHED = ["turn-end", "Finished its turn"];

test("a remote turn shows as started at its message and as finished at its cost", () => {
  const { r, seen } = reader();
  for (let turn = 0; turn < 2; turn++) {
    r.agent(chunk("user", "run the tests"));
    r.agent(usage());
    r.agent(chunk("agent", "Done."));
    r.agent(usage());
    r.agent(TURN_OVER);
  }
  assert.deepEqual(seen, [WORKING, WRITING, FINISHED, WORKING, WRITING, FINISHED]);
});

test("a permission approved remotely clears needs-you when its request is withdrawn", () => {
  const { r, seen } = reader();
  r.agent(
    rpc({
      id: 7,
      method: "session/request_permission",
      params: { sessionId: "s1", toolCall: { title: "touch remote.txt" }, options: [] },
    }),
  );
  r.agent(rpc({ method: "$/cancel_request", params: { requestId: 8 } }));
  assert.deepEqual(seen.at(-1), ["needs-you", "Needs you: touch remote.txt"]);
  r.agent(rpc({ method: "$/cancel_request", params: { requestId: 7 } }));
  const cleared = [
    ["needs-you", "Needs you: touch remote.txt"],
    ["tool", "Permission answered"],
  ];
  // Before the client answers: one may answer a withdrawn request late, or never.
  assert.deepEqual(seen, cleared);
  r.client(rpc({ id: 7, error: { code: -32800, message: "Request cancelled" } }));
  assert.deepEqual(seen, cleared);
});

test("replaying a loaded session's history shows no turn; a remote message after it does", () => {
  const { r, seen } = reader();
  r.client(rpc({ id: 1, method: "session/load", params: { sessionId: "s1", cwd: "/x" } }));
  r.agent(chunk("user", "old prompt"));
  r.agent(chunk("agent", "old reply"));
  r.agent(rpc({ id: 1, result: {} }));
  assert.deepEqual(seen, []);
  r.agent(chunk("user", "new"));
  assert.deepEqual(seen, [WORKING]);
});

test("a load that fails still lets later activity show", () => {
  const { r, seen } = reader();
  r.client(rpc({ id: 1, method: "session/load", params: { sessionId: "s1", cwd: "/x" } }));
  r.agent(chunk("user", "old prompt"));
  r.agent(rpc({ id: 1, error: { code: -32603, message: "load failed" } }));
  assert.deepEqual(seen, []);
  r.agent(chunk("user", "new"));
  assert.deepEqual(seen, [WORKING]);
});

test("a prompt from the client still ends at its answer, not at its cost or an echo", () => {
  const { r, seen } = reader();
  r.client(rpc({ id: 2, method: "session/prompt", params: { sessionId: "s1", prompt: [] } }));
  r.agent(chunk("agent", "Hello"));
  r.agent(chunk("user", "an echo"));
  r.agent(TURN_OVER);
  assert.deepEqual(seen, [WORKING, WRITING]);
  r.agent(rpc({ id: 2, result: { stopReason: "max_tokens" } }));
  assert.deepEqual(seen.at(-1), ["turn-end", "Hit the token limit"]);
});
