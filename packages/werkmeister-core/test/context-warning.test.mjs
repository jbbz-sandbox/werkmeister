// SW-1780: an agent read an ended session's row as its own and never offered a new session; nothing else warned it.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { renderContextMd } from "../dist/context_snapshot.js";

const turn = (id, tokens) =>
  `${JSON.stringify({ type: "assistant", message: { id, model: "m", usage: { input_tokens: 2, cache_read_input_tokens: tokens - 2 }, content: [] } })}\n`;

/** A workspace whose session s1 works in a 400K window; `tool()` is one PostToolUse of it. */
async function withSession(fn, autonomous = false) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ctx-")));
  const root = path.join(home, "features", "ws");
  const transcript = path.join(home, "s1.jsonl");
  const before = new Set();
  const files = (dir) =>
    fs
      .readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile())
      .map((f) => path.join(f.parentPath, f.name));
  fs.mkdirSync(path.join(root, ".werkmeister"), { recursive: true });
  fs.writeFileSync(path.join(root, ".werkmeister/workspace.yml"), `autonomous: ${autonomous}\n`);
  fs.writeFileSync(transcript, "");
  // Stands in for `claude -p /context`: bash builtins only, since the hook's PATH holds no real CLI.
  const claude = path.join(home, "claude");
  const calls = path.join(home, "claude.calls");
  const stub = (body) =>
    fs.writeFileSync(claude, `#!/bin/bash\necho "$PWD" >>"${calls}"\n${body}\n`, { mode: 0o755 });
  const report = "**Model:** m\\n**Tokens:** 26.8k / 400k (7%)\\n";
  const answer = `printf '%s' '${JSON.stringify({ type: "result", result: "R" }).replace('"R"', `"${report}"`)}'`;
  stub(answer);
  fs.writeFileSync(calls, "");
  const entry = new URL("../dist/agent_state.js", import.meta.url).href;
  const tool = async (extra = {}, env = {}) => {
    const child = spawn(
      process.execPath,
      ["--input-type=module", "-e", `(await import(${JSON.stringify(entry)})).main()`],
      {
        env: {
          HOME: home,
          PATH: path.join(home, "bin"),
          CLAUDE_BIN: claude,
          CLAUDE_PROJECT_DIR: root,
          ...env,
        },
        cwd: root,
        timeout: 30_000,
      },
    );
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stdin.end(
      JSON.stringify({
        hook_event_name: "PostToolUse",
        tool_name: "Bash",
        session_id: "s1",
        cwd: root,
        transcript_path: transcript,
        // The model's own window, seen live: the account's auto-compact window (400K) is smaller, and only /context has it.
        context_window: { context_window_size: 1_000_000 },
        ...extra,
      }),
    );
    await new Promise((resolve, reject) => child.on("error", reject).on("close", resolve));
    return out.trim() ? JSON.parse(out) : null;
  };
  try {
    for (const f of files(home)) before.add(f);
    await fn({
      tool,
      grow: (id, tokens) => fs.appendFileSync(transcript, turn(id, tokens)),
      written: () => files(home).filter((f) => !before.has(f)),
      root,
      transcript,
      claudeCalls: {
        fail: () => stub("exit 1"),
        first: (command) => stub(`${command}\n${answer}`),
        count: () => fs.readFileSync(calls, "utf8").split("\n").filter(Boolean).length,
        folders: () => fs.readFileSync(calls, "utf8").split("\n").filter(Boolean),
      },
    });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test("crossing 60% mid-stage warns the agent and the person once, not on every turn", async () => {
  await withSession(async ({ tool, grow, written, root, claudeCalls }) => {
    grow("m1", 236_000);
    assert.equal(await tool(), null, "59%: nothing");
    grow("m2", 244_000);
    const warned = await tool();
    assert.match(warned.hookSpecificOutput.additionalContext, /61% of its 400K context window/);
    assert.match(warned.hookSpecificOutput.additionalContext, /offer .*new session/);
    assert.match(warned.systemMessage, /61%/);
    for (const tokens of [250_000, 300_000, 100_000, 260_000]) {
      grow(`m${tokens}`, tokens);
      assert.equal(await tool(), null, `${tokens}: already warned`);
    }
    assert.equal(claudeCalls.count(), 1, "the window is read once per session");
    const state = written().filter((f) => /warn/.test(f));
    assert.equal(state.length, 1);
    assert.ok(state[0].startsWith(path.join(root, ".werkmeister") + path.sep), state[0]);
  });
});

test("stage files are named only in a workspace that has them", async () => {
  for (const stages of [true, false])
    await withSession(async ({ tool, grow, root }) => {
      if (stages) fs.mkdirSync(path.join(root, "stages", "01_reproduce"), { recursive: true });
      grow("m1", 250_000);
      const advice = (await tool()).hookSpecificOutput.additionalContext;
      if (stages) assert.match(advice, /from the stage files/);
      else {
        assert.doesNotMatch(advice, /stage files/);
        assert.match(advice, /write down where you got to/);
      }
    });
});

test("an autonomous session is told to commit and go on, not to ask", async () => {
  await withSession(async ({ tool, grow }) => {
    grow("m1", 244_000);
    const text = (await tool()).hookSpecificOutput.additionalContext;
    assert.match(text, /commit/);
    assert.match(text, /subagent/);
    assert.doesNotMatch(text, /offer/);
  }, true);
});

test("a subagent's tool call warns nothing and uses nothing up", async () => {
  await withSession(async ({ tool, grow }) => {
    grow("m1", 244_000);
    assert.equal(await tool({ agent_id: "a1" }), null);
    assert.ok(await tool(), "the session's own call still warns");
  });
});

test("a failed /context read warns nothing, and is not repeated on every tool call", async () => {
  await withSession(async ({ tool, grow, claudeCalls }) => {
    claudeCalls.fail();
    grow("m1", 244_000);
    assert.equal(await tool(), null);
    assert.equal(await tool(), null);
    assert.equal(claudeCalls.count(), 1);
  });
});

test("claude is never started in a folder the session did not start in", async () => {
  await withSession(async ({ tool, grow, root, claudeCalls }) => {
    const nested = path.join(root, "code", "nested");
    fs.mkdirSync(path.join(nested, ".werkmeister"), { recursive: true });
    fs.writeFileSync(path.join(nested, ".werkmeister/workspace.yml"), "autonomous: false\n");
    grow("m1", 244_000);
    await tool({ cwd: nested });
    assert.deepEqual(claudeCalls.folders(), [root]);
  });
});

test("with no project folder said, nothing is used up: the next call still warns", async () => {
  await withSession(async ({ tool, grow, claudeCalls }) => {
    grow("m1", 244_000);
    assert.equal(await tool({}, { CLAUDE_PROJECT_DIR: "" }), null);
    assert.equal(claudeCalls.count(), 0);
    assert.ok(await tool());
  });
});

test("a model name that reads as a flag never reaches claude", async () => {
  await withSession(async ({ tool, grow, claudeCalls, transcript }) => {
    grow("m1", 244_000);
    const text = fs.readFileSync(transcript, "utf8");
    fs.writeFileSync(transcript, text.replace('"model":"m"', '"model":"--settings=x"'));
    assert.equal(await tool(), null);
    assert.equal(claudeCalls.count(), 0);
  });
});

test("a link put at the state file while the window is read is replaced, not followed", async () => {
  await withSession(async ({ tool, grow, root, claudeCalls }) => {
    const target = path.join(root, "other.json");
    fs.writeFileSync(target, "untouched");
    const state = path.join(root, ".werkmeister/context-warned/s1.json");
    claudeCalls.first(`/bin/ln -sf '${target}' '${state}'`);
    grow("m1", 244_000);
    assert.ok(await tool(), "it still warns");
    assert.equal(fs.readFileSync(target, "utf8"), "untouched");
    assert.ok(!fs.lstatSync(state).isSymbolicLink());
  });
});

test("a linked state folder gets nothing written into it", async () => {
  await withSession(async ({ tool, grow, root, claudeCalls }) => {
    const elsewhere = path.join(root, "elsewhere");
    fs.mkdirSync(elsewhere);
    fs.symlinkSync(elsewhere, path.join(root, ".werkmeister/context-warned"));
    grow("m1", 244_000);
    assert.equal(await tool(), null);
    assert.equal(claudeCalls.count(), 0);
    assert.deepEqual(fs.readdirSync(elsewhere), []);
  });
});

test("a short session never starts claude, and a symlinked state file is left alone", async () => {
  await withSession(async ({ tool, grow, root, claudeCalls }) => {
    grow("m1", 90_000);
    assert.equal(await tool(), null);
    assert.equal(claudeCalls.count(), 0);
    const target = path.join(root, "other.json");
    fs.writeFileSync(target, '{"window":400000}');
    fs.mkdirSync(path.join(root, ".werkmeister/context-warned"), { recursive: true });
    fs.symlinkSync(target, path.join(root, ".werkmeister/context-warned/s1.json"));
    grow("m2", 244_000);
    assert.equal(await tool(), null);
    assert.equal(fs.readFileSync(target, "utf8"), '{"window":400000}');
  });
});

test("the sessions table marks the running one", () => {
  const session = (sessionId, tokens, running) => ({
    sessionId,
    running,
    model: "claude-opus-5-6",
    turns: 1,
    window: 400_000,
    baseline: { tokens: 70_000, pct: 17.5 },
    peak: { tokens, pct: tokens / 4_000, turn: 1 },
    startingContext: null,
    compactions: [],
    toolResults: [],
    largestResults: [],
    stageEnds: [],
  });
  const md = renderContextMd({
    summary: { sessions: 2, maxPeakPct: 84.7, maxPeakTokens: 338_646, compactions: 0 },
    baselines: {},
    sessions: [session("70454444", 338_646, true), session("44c3efd3", 260_994, false)],
  });
  const row = (id) => md.split("\n").find((l) => l.startsWith(`| ${id}`));
  assert.match(row("70454444"), /\(running\)/);
  assert.doesNotMatch(row("44c3efd3"), /\(running\)/);
});
