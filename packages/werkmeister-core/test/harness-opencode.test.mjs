// The OpenCode adapter (SW-385): `harness: opencode` init writes AGENTS.md, .agents/skills,
// the plugin and opencode.json; the generated plugin feeds werkmeister's hook commands on
// both OpenCode plugin APIs; sessions run over `opencode run`. The external binaries
// (`werkmeister`, `opencode`) are shell fakes on PATH; the plugin is the real generated file.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { harnessFor, harnessLayoutFor, parseHarnessId } from "../dist/harness/layout.js";
import { OPENCODE_PLUGIN_PATH, writeOpencodeHooks } from "../dist/harness/opencode/hooks.js";
import { opencodeAdapter } from "../dist/harness/opencode/index.js";
import { opencodeResumeCommand, opencodeSendArgs } from "../dist/harness/opencode/session.js";
import { runTurn, turnStatus } from "../dist/harness/turn.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withSandboxHome, writeSessionState } from "./fixtures.mjs";

pinWerkmeisterRoot();
process.env.WERKMEISTER_ROOT = path.join(import.meta.dirname, "..", "..", "..", "apps", "cli");

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const script = (file, body) => {
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`);
  fs.chmodSync(file, 0o755);
  return file;
};
const workspace = (harness) => {
  const root = tmp("oc-ws-");
  fs.mkdirSync(path.join(root, ".werkmeister"));
  fs.writeFileSync(
    path.join(root, ".werkmeister", "workspace.yml"),
    `task: OpenCode run\nwork_type: feature\ncontext_strategy: jit\n${harness ? `harness: ${harness}\n` : ""}`,
  );
  return root;
};

/** A fake `werkmeister` on PATH that logs `<cmd> <stdin>` and denies the command named in $DENY. */
function fakeWerkmeister() {
  const bin = tmp("oc-bin-");
  const log = path.join(bin, "calls.log");
  script(
    path.join(bin, "werkmeister"),
    `in=$(cat); printf '%s %s\\n' "$2" "$in" >> "${log}"
[ "$2" = "$DENY" ] && printf '%s\\n' '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"denied by '"$2"'"}}'
[ "$2" = "$BLOCK" ] && printf '%s\\n' '{"decision":"block","reason":"workspace is paused"}'
exit 0`,
  );
  const calls = () =>
    fs.existsSync(log)
      ? fs
          .readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .map((l) => {
            const i = l.indexOf(" ");
            return { cmd: l.slice(0, i), input: JSON.parse(l.slice(i + 1)) };
          })
      : [];
  return { bin, calls, reset: () => fs.rmSync(log, { force: true }) };
}

async function withPath(dir, fn) {
  const saved = process.env.PATH;
  process.env.PATH = `${dir}:/usr/bin:/bin`;
  try {
    return await fn();
  } finally {
    process.env.PATH = saved;
    delete process.env.DENY;
  }
}

async function loadPlugin(root) {
  writeOpencodeHooks(root);
  const file = path.join(root, OPENCODE_PLUGIN_PATH);
  return (await import(`${pathToFileURL(file).href}?t=${Date.now()}`)).default;
}

// The event shapes OpenCode 2.6.7 sends a V2 plugin.
const T0 = 1_800_000_000_000;
const event = (type, sessionID, directory, data = {}) => ({
  type,
  created: T0,
  ...(directory && { location: { directory } }),
  data: { sessionID, ...data },
});
const said = (id, dir, text) =>
  event("session.inbox.enqueued", id, dir, {
    inboxID: `msg_${text}`,
    item: { type: "user", payload: { text, files: [] } },
  });
/** One turn: the tool call arrives before the text above it, and the end carries no location. */
const turn = (id, dir) => {
  const m = { assistantMessageID: "msg_a1" };
  const input = { command: "npm test\n--watch", content: "a whole file" };
  return [
    said(id, dir, "run tests"),
    event("session.tool.input.started", id, dir, { ...m, id: "call_1", name: "shell" }),
    event("session.tool.called", id, dir, { ...m, id: "call_1", input }),
    event("session.text.ended", id, dir, { ...m, ordinal: 0, text: "Running." }),
    event("session.execution.succeeded", id),
  ];
};
/** Loads *root*'s plugin as OpenCode does, prompts in *prompted*, then plays *events* to their end. */
async function play(root, events, prompted = []) {
  const plugin = await loadPlugin(root);
  let release;
  const done = new Promise((r) => (release = r));
  const hook = async () => {};
  let prompt;
  await plugin.setup({
    location: { directory: root },
    tool: { hook },
    session: { hook: async (_name, fn) => (prompt = fn) },
    event: {
      subscribe: async function* () {
        for (const sessionID of prompted) await prompt({ sessionID });
        yield* events;
        release();
      },
    },
  });
  await done;
}
const liveFile = (root, id) => path.join(root, ".werkmeister", "opencode-live", `${id}.jsonl`);
const TURN_ROWS = [
  ["user", "run tests"],
  ["assistant", "Running."],
  ["tool", "shell: npm test"],
];
const rowsOf = (file) =>
  opencodeAdapter.parseSession(fs.readFileSync(file, "utf8")).map((m) => [m.role, m.text]);

test("plugin, live chat: a turn's rows land in the workspace, text above its tool call", async () => {
  const wm = fakeWerkmeister();
  try {
    await withSandboxHome(async () => {
      const root = path.join(process.env.HOME, "ws");
      fs.mkdirSync(root);
      await withPath(wm.bin, () => play(root, turn("ses_a", root)));
      const file = liveFile(root, "ses_a");
      assert.ok(fs.realpathSync(file).startsWith(fs.realpathSync(process.env.HOME) + path.sep));
      assert.deepEqual(rowsOf(file), TURN_ROWS);
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
      assert.doesNotMatch(fs.readFileSync(file, "utf8"), /a whole file/);
      // A line still being written is left for the next read.
      fs.appendFileSync(file, '{"type":"user","id":"x","te');
      assert.deepEqual(rowsOf(file), TURN_ROWS);
    });
  } finally {
    fs.rmSync(wm.bin, { recursive: true, force: true });
  }
});

test("plugin, shared service: another workspace's turn leaves no chat and no Stop here", async () => {
  const root = tmp("oc-mine-");
  const other = tmp("oc-theirs-");
  const wm = fakeWerkmeister();
  try {
    await withPath(wm.bin, () =>
      play(root, [...turn("ses_theirs", other), ...turn("ses_mine", root)]),
    );
    assert.deepEqual(
      wm.calls().map((c) => [c.input.hook_event_name, c.input.session_id]),
      [["Stop", "ses_mine"]],
    );
    assert.deepEqual(fs.readdirSync(path.dirname(liveFile(root, "x"))), ["ses_mine.jsonl"]);
  } finally {
    for (const d of [root, other, wm.bin]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test("plugin, live file: a second process appends, a delete removes it, a bad id or failed write is skipped", async () => {
  const root = tmp("oc-life-");
  const wm = fakeWerkmeister();
  const file = liveFile(root, "ses_a");
  try {
    await withPath(wm.bin, async () => {
      await play(root, turn("ses_a", root));
      await play(root, [said("ses_a", root, "again"), said("../../escaped", root, "no")]);
      assert.deepEqual(rowsOf(file), [...TURN_ROWS, ["user", "again"]]);
      assert.deepEqual(fs.readdirSync(path.dirname(file)), ["ses_a.jsonl"]);
      assert.ok(!fs.existsSync(path.join(root, "escaped.jsonl")));

      wm.reset();
      await play(root, [event("session.deleted", "ses_a")]);
      assert.ok(!fs.existsSync(file));
      assert.equal(wm.calls()[0].input.hook_event_name, "SessionEnd");

      fs.rmSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(path.dirname(file), "not a folder");
      wm.reset();
      // The card still goes to done: a turn's end is known by its prompt, not only by its file.
      const end = event("session.execution.succeeded", "ses_a");
      await play(root, [said("ses_a", root, "lost"), end], ["ses_a"]);
      assert.deepEqual(
        wm.calls().map((c) => c.input.hook_event_name),
        ["UserPromptSubmit", "Stop"],
      );
    });
  } finally {
    for (const d of [root, wm.bin]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test("sessionSource: the newest or pinned session's live file, and the live files alone when the CLI fails", async () => {
  const root = workspace("opencode");
  const bin = tmp("oc-src-");
  const saved = process.env.OPENCODE_BIN;
  const source = async (id) => {
    const s = await opencodeAdapter.sessionSource(root, id);
    return [s.sessionId, s.sessionFile];
  };
  try {
    const list = [
      { id: "ses_new", directory: root, updated: T0 + 1 },
      { id: "ses_old", directory: root, updated: T0 },
      { id: "ses_none", directory: root, updated: T0 - 1 },
    ];
    fs.writeFileSync(path.join(bin, "list.json"), JSON.stringify(list));
    process.env.OPENCODE_BIN = script(path.join(bin, "opencode"), `cat "${bin}/list.json"`);
    assert.deepEqual(await source(), ["ses_new", null]);

    fs.mkdirSync(path.dirname(liveFile(root, "x")));
    // A subagent's session has a live file too, and the CLI's list leaves it out.
    for (const [i, id] of ["ses_new", "ses_old", "ses_child"].entries()) {
      fs.writeFileSync(liveFile(root, id), "");
      fs.utimesSync(liveFile(root, id), i + 1, i + 1);
    }
    assert.deepEqual(await source(), ["ses_new", liveFile(root, "ses_new")]);
    assert.deepEqual(await source("ses_old"), ["ses_old", liveFile(root, "ses_old")]);
    assert.deepEqual(await source("ses_none"), ["ses_none", null]);
    fs.writeFileSync(path.join(root, ".werkmeister", "x.jsonl"), "");
    assert.equal((await source("../x"))[1], null);
    // The newest file changes nothing about the card: its state comes from the hook record.
    const src = await opencodeAdapter.sessionSource(root);
    assert.equal((await opencodeAdapter.agentSignal("oc-src", root, src)).signal.agent, "idle");

    // Rows can land faster than the CLI answers: reads that overlap share one call.
    const ran = path.join(bin, "ran");
    process.env.OPENCODE_BIN = script(
      path.join(bin, "opencode"),
      `echo x >> "${ran}"; sleep 0.3; cat "${bin}/list.json"`,
    );
    const both = await Promise.all([source(), source("ses_old")]);
    assert.deepEqual(
      both.map(([id]) => id),
      ["ses_new", "ses_old"],
    );
    assert.equal(fs.readFileSync(ran, "utf8"), "x\n");
    await source();
    assert.equal(fs.readFileSync(ran, "utf8"), "x\nx\n");

    // An empty list is an answer: a send with no id must start a session, not resume a leftover's.
    process.env.OPENCODE_BIN = script(path.join(bin, "opencode"), "echo '[]'");
    assert.deepEqual(await source(), [null, null]);

    process.env.OPENCODE_BIN = script(path.join(bin, "opencode"), "exit 1");
    assert.deepEqual(await source(), ["ses_child", liveFile(root, "ses_child")]);
    assert.deepEqual(await source("ses_old"), ["ses_old", liveFile(root, "ses_old")]);
  } finally {
    if (saved === undefined) delete process.env.OPENCODE_BIN;
    else process.env.OPENCODE_BIN = saved;
    for (const d of [root, bin]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test("parseHarnessId accepts opencode", () => {
  assert.equal(parseHarnessId("opencode"), "opencode");
  assert.throws(() => parseHarnessId("gemini"), /claude, mcp, codex, opencode, cursor/);
});

test("jit init on opencode: AGENTS.md, .agents/skills, plugin, opencode.json, no .claude/, partial hooks named", async () => {
  const std = tmp("oc-std-");
  const root = workspace("opencode");
  try {
    fs.mkdirSync(path.join(std, "comments"));
    fs.writeFileSync(
      path.join(std, "comments", "STANDARD.md"),
      '---\ndomain: comments\nuniversal: 1\napplies_to:\n  - "**/*"\nphase: [implement]\nsummary: why\n---\n\n# Comments\n',
    );
    const reporter = collectingReporter();
    await withSandboxHome(() => withReporter(reporter, () => initWorkspace({}, root)), {
      config: `overrides:\n  standards_dir: ${std}\n`,
    });

    assert.equal(harnessLayoutFor(root).id, "opencode");
    const agentsMd = fs.readFileSync(path.join(root, "AGENTS.md"), "utf8");
    assert.match(agentsMd, /generated for OpenCode/);
    assert.match(agentsMd, /Session-start context and auto-stop do not run/);
    assert.ok(!fs.existsSync(path.join(root, "CLAUDE.md")), "CLAUDE.md written");
    assert.ok(!fs.existsSync(path.join(root, ".claude")), ".claude/ written");
    assert.ok(!fs.existsSync(path.join(root, ".devcontainer")), "Claude devcontainer written");
    assert.ok(
      fs.readdirSync(path.join(root, ".agents", "skills")).some((s) => s.startsWith("w9r-")),
    );
    assert.match(
      fs.readFileSync(path.join(root, OPENCODE_PLUGIN_PATH), "utf8"),
      /^\/\/ Managed by werkmeister/,
    );
    const config = JSON.parse(fs.readFileSync(path.join(root, "opencode.json"), "utf8"));
    assert.deepEqual(Object.keys(config.mcp), ["werkmeister"]);
    assert.equal(config.mcp.werkmeister.type, "remote");
    assert.match(config.mcp.werkmeister.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    assert.deepEqual(config.mcp.werkmeister.headers, {
      Authorization: "Bearer {file:.werkmeister/token}",
    });
    assert.equal(config.permission.bash["werkmeister infra down*"], "deny");
    assert.equal(config.permission.bash["w9r machine setup*"], "deny");
    assert.equal(config.permission.bash["gh pr merge*"], "deny");
    const partial = reporter
      .text()
      .split("\n")
      .filter((l) =>
        /hooks: partial on opencode \(session-start context, auto-stop do not run\)/.test(l),
      );
    assert.equal(partial.length, 1, reporter.text());
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(std, { recursive: true, force: true });
  }
});

test("writeOpencodeHooks keeps the person's opencode.json keys and leaves a non-JSON file alone", () => {
  const root = tmp("oc-cfg-");
  try {
    const file = path.join(root, "opencode.json");
    fs.writeFileSync(
      file,
      JSON.stringify({
        theme: "x",
        mcp: { other: { type: "local" } },
        permission: { bash: "ask" },
      }),
    );
    withReporter(collectingReporter(), () => writeOpencodeHooks(root));
    const config = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(config.theme, "x");
    // The person's catch-all stays, first, so werkmeister's denies match last and win.
    assert.equal(Object.keys(config.permission.bash)[0], "*");
    assert.equal(config.permission.bash["*"], "ask");
    assert.deepEqual(Object.keys(config.mcp).sort(), ["other", "werkmeister"]);

    const jsonc = '{\n  // mine\n  "theme": "y"\n}\n';
    fs.writeFileSync(file, jsonc);
    const reporter = collectingReporter();
    withReporter(reporter, () => writeOpencodeHooks(root));
    assert.equal(fs.readFileSync(file, "utf8"), jsonc);
    assert.match(reporter.text(), /opencode\.json is not plain JSON/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("plugin, V1 API: edits go to gate and agent-state, a pr-guard deny blocks bash, idle is Stop", async () => {
  const root = tmp("oc-v1-");
  const empty = tmp("oc-empty-");
  const wm = fakeWerkmeister();
  try {
    const plugin = await loadPlugin(root);
    const hooks = await plugin.server({ directory: root });
    await withPath(wm.bin, async () => {
      await hooks["tool.execute.before"](
        { tool: "edit", sessionID: "s1" },
        { args: { filePath: "/x/a.ts", oldString: "a" } },
      );
      assert.deepEqual(
        wm.calls().map((c) => c.cmd),
        ["gate", "agent-state"],
      );
      const [gate] = wm.calls();
      assert.equal(gate.input.hook_event_name, "PreToolUse");
      assert.equal(gate.input.tool_name, "Edit");
      assert.equal(gate.input.tool_input.file_path, "/x/a.ts");
      assert.equal(gate.input.session_id, "s1");
      assert.equal(gate.input.cwd, root);

      wm.reset();
      process.env.DENY = "pr-guard";
      await assert.rejects(
        hooks["tool.execute.before"](
          { tool: "bash", sessionID: "s1" },
          { args: { command: "gh pr create" } },
        ),
        /denied by pr-guard/,
      );
      assert.deepEqual(wm.calls()[0].input.tool_input, { command: "gh pr create" });
      delete process.env.DENY;

      wm.reset();
      const patchText = "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-a\n+b\n*** End Patch";
      await hooks["tool.execute.before"](
        { tool: "apply_patch", sessionID: "s1" },
        { args: { patchText } },
      );
      assert.equal(wm.calls()[0].cmd, "gate");
      assert.equal(wm.calls()[0].input.tool_name, "apply_patch");
      assert.deepEqual(wm.calls()[0].input.tool_input, { command: patchText });

      process.env.BLOCK = "agent-state";
      await assert.rejects(hooks["chat.message"]({ sessionID: "s1" }), /workspace is paused/);
      delete process.env.BLOCK;

      wm.reset();
      await hooks.event({
        event: {
          type: "session.status",
          properties: { sessionID: "s1", status: { type: "idle" } },
        },
      });
      await hooks.event({
        event: {
          type: "session.status",
          properties: { sessionID: "s1", status: { type: "busy" } },
        },
      });
      assert.deepEqual(
        wm.calls().map((c) => c.input.hook_event_name),
        ["Stop"],
      );
    });
    // No werkmeister on PATH: the plugin must not get in the way.
    await withPath(empty, () =>
      hooks["tool.execute.before"]({ tool: "bash", sessionID: "s1" }, { args: { command: "ls" } }),
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(empty, { recursive: true, force: true });
    fs.rmSync(wm.bin, { recursive: true, force: true });
  }
});

test("plugin, V2 API: a gate deny throws from execute.before, subscribed events reach agent-state", async () => {
  const root = tmp("oc-v2-");
  const wm = fakeWerkmeister();
  try {
    const plugin = await loadPlugin(root);
    assert.equal(plugin.id, "werkmeister");
    const toolHooks = {};
    const sessionHooks = {};
    let release;
    const done = new Promise((r) => (release = r));
    const events = [
      // OpenCode 2.2.5's own names; a started turn is already covered by the prompt hook.
      { type: "session.execution.started", data: { sessionID: "s2" } },
      { type: "permission.asked", data: { sessionID: "s2", title: "Run rm -rf?" } },
      { type: "session.execution.succeeded", data: { sessionID: "s2" } },
    ];
    const ctx = {
      location: { directory: root },
      tool: { hook: async (name, fn) => (toolHooks[name] = fn) },
      session: { hook: async (name, fn) => (sessionHooks[name] = fn) },
      event: {
        subscribe: async function* () {
          await sessionHooks.prompt({ sessionID: "s2", prompt: { text: "hi" } });
          for (const e of events) yield e;
          release();
        },
      },
    };
    await withPath(wm.bin, async () => {
      const cleanup = await plugin.setup(ctx);
      await done;
      assert.deepEqual(
        wm.calls().map((c) => c.input.hook_event_name),
        ["UserPromptSubmit", "Notification", "Stop"],
      );
      assert.equal(wm.calls()[1].input.notification_type, "permission_prompt");
      assert.equal(wm.calls()[1].input.message, "Run rm -rf?");

      wm.reset();
      process.env.DENY = "gate";
      await assert.rejects(
        toolHooks["execute.before"]({
          tool: "write",
          sessionID: "s2",
          input: { filePath: "/x/b.ts" },
        }),
        /denied by gate/,
      );
      assert.equal(wm.calls()[0].input.tool_name, "Write");
      delete process.env.DENY;

      // 2.2.5 names its shell tool `shell`; it reaches the PR guard like Claude's Bash.
      wm.reset();
      await toolHooks["execute.before"]({
        tool: "shell",
        sessionID: "s2",
        input: { command: "gh pr create" },
      });
      assert.deepEqual(
        wm.calls().map((c) => [c.cmd, c.input.tool_name, c.input.tool_input.command]),
        [
          ["pr-guard", "Bash", "gh pr create"],
          ["agent-state", "Bash", "gh pr create"],
        ],
      );

      wm.reset();
      await sessionHooks.prompt({ sessionID: "s2", prompt: { text: "hi" } });
      assert.equal(wm.calls()[0].input.hook_event_name, "UserPromptSubmit");
      process.env.BLOCK = "agent-state";
      await assert.rejects(sessionHooks.prompt({ sessionID: "s2" }), /workspace is paused/);
      delete process.env.BLOCK;
      cleanup();
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(wm.bin, { recursive: true, force: true });
  }
});

test("opencode argv: model only in provider/model form, session, --auto only unattended", () => {
  assert.deepEqual(opencodeSendArgs("hi", null, "sonnet"), ["run", "--format", "json", "hi"]);
  assert.deepEqual(
    opencodeSendArgs("hi", "ses_1", "anthropic/claude-sonnet-5-5", { unattended: true }),
    [
      "run",
      "--format",
      "json",
      "--model",
      "anthropic/claude-sonnet-5-5",
      "--session",
      "ses_1",
      "--auto",
      "hi",
    ],
  );
  assert.equal(
    opencodeResumeCommand("ses_1", "sonnet", "go on"),
    "opencode --session 'ses_1' --prompt 'go on'",
  );
});

test("sessions over a fake opencode: run, list, export, agent state; harnessFor dispatches by workspace", async () => {
  const root = workspace("opencode");
  const other = tmp("oc-other-");
  const bin = tmp("oc-oc-");
  const extra = [];
  const ws = (h) => {
    const d = workspace(h);
    extra.push(d);
    return d;
  };
  const saved = process.env.OPENCODE_BIN;
  try {
    const real = fs.realpathSync(root);
    // The shapes `session list --format json` and `session export` print on OpenCode 2.2.5.
    const list = [
      { id: "ses_old", title: "old", directory: real, created: 1, updated: 1_700_000_000_000 },
      { id: "ses_new", title: "new", directory: root, created: 2, updated: 1_800_000_000_000 },
      { id: "ses_elsewhere", title: "x", directory: other, updated: 1_900_000_000_000 },
    ];
    const exported = {
      info: { id: "ses_new" },
      messages: [
        { type: "user", time: { created: 1_800_000_000_000 }, text: "run tests" },
        {
          type: "assistant",
          time: { created: 1_800_000_001_000 },
          content: [
            { type: "text", text: "Running." },
            { type: "tool", name: "shell", state: { input: { command: "npm test\n--watch" } } },
          ],
        },
        { type: "idle", outcome: "succeeded" },
      ],
    };
    fs.writeFileSync(path.join(bin, "list.json"), JSON.stringify(list));
    fs.writeFileSync(path.join(bin, "export.json"), JSON.stringify(exported));
    process.env.OPENCODE_BIN = script(
      path.join(bin, "opencode"),
      `case "$1" in
  session) case "$2" in
    list) cat "${bin}/list.json" ;;
    export) [ "$3" = ses_new ] && cat "${bin}/export.json" ;;
  esac ;;
  run) printf '%s\\n' "$@" > "${bin}/run.args" ;;
esac`,
    );

    assert.equal(harnessFor(root), opencodeAdapter);
    assert.equal(harnessFor(ws(null)).id, "claude");
    // mcp keeps Claude's (idle) session readers, as on main (SW-189).
    assert.equal(harnessFor(ws("mcp")).id, "claude");
    assert.equal(harnessFor(ws("nonsense")).id, "claude");

    const sessions = await opencodeAdapter.listSessions(root);
    assert.deepEqual(
      sessions.map((s) => [s.sessionId, s.isNewest]),
      [
        ["ses_new", true],
        ["ses_old", false],
      ],
    );
    const t = await opencodeAdapter.transcript(root, 20);
    assert.equal(t.sessionId, "ses_new");
    assert.equal(t.sessionCount, 2);
    assert.equal(t.updatedAt, new Date(1_800_000_000_000).toISOString());
    assert.deepEqual(
      t.messages.map((m) => [m.role, m.text]),
      [
        ["user", "run tests"],
        ["assistant", "Running."],
        ["tool", "shell: npm test"],
      ],
    );
    assert.equal((await opencodeAdapter.transcript(root, 1)).messages.length, 1);
    assert.equal(await opencodeAdapter.sessionStartDir(root, "ses_old"), root);
    assert.equal(await opencodeAdapter.sessionStartDir(root, "ses_gone"), null);

    const result = await opencodeAdapter.sendTurn("oc-key", root, "hello", "ses_new", null, {
      wait: true,
    });
    assert.deepEqual(result, { denied: [] });
    assert.equal(turnStatus("oc-key").state, "done");
    // The headless turn's own `working` record (its Stop was lost on exit) reads as done.
    writeSessionState(root, "working");
    assert.equal((await opencodeAdapter.agentSignal("oc-key", root, null)).signal.agent, "done");
    // A failed turn's stuck `working` record reads idle, at the record's time.
    await assert.rejects(
      runTurn("oc-fail", process.execPath, ["-e", "process.exit(3)"], root, true),
    );
    const at = new Date(Date.now() - 1000).toISOString();
    writeSessionState(root, "working", { at });
    const failed = (await opencodeAdapter.agentSignal("oc-fail", root, null)).signal;
    assert.deepEqual([failed.state, failed.agent, failed.at], ["failed", "idle", at]);
    fs.rmSync(path.join(root, ".werkmeister", "sessions"), { recursive: true });
    assert.deepEqual(fs.readFileSync(path.join(bin, "run.args"), "utf8").trim().split("\n"), [
      "run",
      "--format",
      "json",
      "--session",
      "ses_new",
      "hello",
    ]);

    assert.equal((await opencodeAdapter.agentSignal("idle-key", root, null)).signal.agent, "idle");
    writeSessionState(root, "needs-you", { question: "Merge?", at: "2026-11-05T00:00:00.000Z" });
    const { signal } = await opencodeAdapter.agentSignal("idle-key", root, null);
    assert.equal(signal.agent, "needs-you");
    assert.equal(signal.question, "Merge?");
  } finally {
    if (saved === undefined) delete process.env.OPENCODE_BIN;
    else process.env.OPENCODE_BIN = saved;
    for (const d of [root, other, bin, ...extra]) fs.rmSync(d, { recursive: true, force: true });
  }
});
