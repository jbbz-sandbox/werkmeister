// SW-195: the URI handler's parsing and quoting, and that it round-trips what core builds.

import assert from "node:assert/strict";
import { test } from "node:test";
import { harnessFor } from "werkmeister-core/harness_layout";
import { claudeLaunchUri, reconcileLaunchUri } from "werkmeister-core/launcher";
import { parseLaunchUri, sessionTabName, shellQuote } from "../out/harness/claude/uri.js";

const parts = (uri) => {
  const u = new URL(uri);
  return [u.pathname, u.search.slice(1)];
};
// A folder with no `harness:` is Claude's; `harness()` would read the developer's own config.yaml.
const claude = (id, prompt, opts) => harnessFor("/").resumeCommand(id, null, prompt, opts);
const parse = (uriPath, query, matched) => parseLaunchUri(uriPath, query, claude, matched);

test("each mode builds its claude command", () => {
  assert.deepEqual(parse("/claude", "workspace=ws&mode=new"), {
    kind: "claude",
    workspace: "ws",
    command: "claude",
  });
  assert.equal(parse("/claude", "workspace=ws&mode=continue").command, "claude --continue");
  assert.equal(
    parse("/claude", "workspace=ws&mode=resume&session=abc-1").command,
    "claude --resume abc-1",
  );
});

// SW-1465: the handler hands each mode to the workspace's adapter; core pins each harness's flags.
test("each mode reaches the workspace's command builder with its session, prompt and options", () => {
  const calls = [];
  const record = (...args) => {
    calls.push(args);
    return "cmd";
  };
  for (const q of [
    "workspace=ws&mode=new",
    "workspace=ws&mode=continue",
    "workspace=ws&mode=resume&session=019a-ff",
    "workspace=ws&mode=new&prompt=hi",
    "workspace=ws&mode=resume&session=s1&remote_control=1",
  ])
    assert.equal(parseLaunchUri("/claude", q, record, "ws").command, "cmd");
  assert.deepEqual(calls, [
    [null, undefined, { last: false }],
    [null, undefined, { last: true }],
    ["019a-ff", undefined, { last: false }],
    [null, "hi", { last: false }],
    ["s1", undefined, { last: false, remoteControl: "ws" }],
  ]);
});

test("the prompt is one single-quoted argv, whatever it holds", () => {
  const prompt = 'it\'s $(id) `x` "y" && rm';
  const { command } = parse(
    "/claude",
    new URLSearchParams({ workspace: "ws", mode: "new", prompt }).toString(),
  );
  assert.equal(command, `claude ${shellQuote(prompt)}`);
  assert.equal(command, `claude 'it'\\''s $(id) \`x\` "y" && rm'`);
});

test("bad input throws instead of running anything", () => {
  assert.throws(() => parse("/run", "cmd=ls"), /Unknown werkmeister URI path/);
  assert.throws(() => parse("/claude", "mode=new"), /Missing workspace/);
  assert.throws(() => parse("/claude", "workspace=ws&mode=open"), /Unknown mode/);
  assert.throws(() => parse("/claude", "workspace=ws&mode=resume"), /Bad session id/);
  assert.throws(() => parse("/claude", "workspace=ws&mode=resume&session=a;rm"), /Bad session id/);
  assert.throws(() => parse("/reconcile", "slug=../etc"), /Bad reconcile slug/);
  assert.throws(() => parse("/reconcile", "slug=repo"), /Bad reconcile slug/);
});

test("round-trips the URIs werkmeister-core builds", () => {
  assert.deepEqual(
    parse(...parts(claudeLaunchUri({ workspace: "ws-1", sessionId: "s-1", prompt: "go" }))),
    { kind: "claude", workspace: "ws-1", command: "claude --resume s-1 'go'" },
  );
  assert.deepEqual(parse(...parts(claudeLaunchUri({ workspace: "ws-1", sessionId: null }))), {
    kind: "claude",
    workspace: "ws-1",
    command: "claude",
  });
  assert.deepEqual(parse(...parts(reconcileLaunchUri("my-repo-42"))), {
    kind: "reconcile",
    slug: "my-repo-42",
  });
});

test("SW-499: remote_control=1 names the matched workspace, never the query", () => {
  const rc = (query, matched) => parse("/claude", query, matched).command;
  assert.equal(rc("workspace=ws&mode=new&remote_control=1", "ws"), "claude --remote-control 'ws'");
  assert.equal(
    rc("workspace=ws&mode=new&remote_control=1&prompt=hi", "ws"),
    "claude --remote-control 'ws' 'hi'",
  );
  // The handler matches by exact name, so a crafted name has no match.
  assert.throws(
    () => rc("workspace=ws%27%3Brm%20-rf%20~&mode=new&remote_control=1", undefined),
    /remote_control needs an existing workspace/,
  );
  const named = rc("workspace=evil&mode=new&remote_control=1", "ws");
  assert.equal(named, "claude --remote-control 'ws'");
  assert.doesNotMatch(named, /evil/);
  assert.throws(() => rc("workspace=ws&mode=new&remote_control=yes", "ws"), /Bad remote_control/);
});

test("a session tab leads with the issue key so it matches the card (SW-864)", () => {
  assert.equal(sessionTabName("sw-864-vscode-ui-revamp"), "SW-864 · vscode-ui-revamp");
  assert.equal(sessionTabName("sandbox-110-repo-dir-drift"), "SANDBOX-110 · repo-dir-drift");
  assert.equal(sessionTabName("bwell"), "bwell");
  assert.equal(sessionTabName("jit-ws1"), "jit-ws1");
});

// SW-693: Continue brings a live session terminal forward instead of opening a second one.
test("liveSessionTerminal: the workspace's open session terminal, never an exited one", async () => {
  const { liveSessionTerminal } = await import("../out/harness/claude/uri.js");
  const name = sessionTabName("sw-693-continue");
  const live = { name, exitStatus: undefined };
  const exited = { name, exitStatus: { code: 0 } };
  const other = { name: sessionTabName("sw-1-other"), exitStatus: undefined };
  const busy = () => false;
  assert.equal(liveSessionTerminal([other, live], "sw-693-continue", "claude", busy), live);
  assert.equal(liveSessionTerminal([other], "sw-693-continue", "claude", busy), undefined);
  assert.equal(liveSessionTerminal([exited], "sw-693-continue", "claude", busy), undefined);
  const old = { name: "codex sw-693-continue", exitStatus: undefined };
  assert.equal(
    liveSessionTerminal([old], "sw-693-continue", "codex", busy),
    old,
    "a pre-SW-864 tab name",
  );
  // SW-496: the shell is open but its session has ended; a second tab of the name still runs one.
  const idle = { name, exitStatus: undefined };
  const isIdle = (term) => term === idle;
  assert.equal(liveSessionTerminal([idle], "sw-693-continue", "claude", isIdle), undefined);
  assert.equal(liveSessionTerminal([idle, live], "sw-693-continue", "claude", isIdle), live);
});

test("SW-496: /focus takes a workspace name and nothing else", () => {
  assert.deepEqual(parse("/focus", "workspace=ws&prompt=hi&mode=new"), {
    kind: "focus",
    workspace: "ws",
  });
  assert.throws(() => parse("/focus", ""), /Missing workspace/);
});
