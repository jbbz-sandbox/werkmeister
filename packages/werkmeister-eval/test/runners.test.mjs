// Each runner's parser on a stream recorded from a real run (2026-12-24, trimmed; a deny-once hook
// refused the first write). OpenCode's is built from core's export reader: it wasn't installed.
// Run: pnpm run build && node --test test/runners.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const { claude } = await import("../dist/standards-delivery/runners/claude.js");
const { codex } = await import("../dist/standards-delivery/runners/codex.js");
const { grok } = await import("../dist/standards-delivery/runners/grok.js");
const { opencode } = await import("../dist/standards-delivery/runners/opencode.js");
const { toCall } = await import("../dist/standards-delivery/runners/common.js");

const stream = (f) => fs.readFileSync(new URL(`fixtures/streams/${f}`, import.meta.url), "utf8");
const edits = (p) => p.calls.map((c) => [c.tool, c.isError, c.result.includes("Standards gate")]);

test("claude: the denied write, the retry, cost and the init skill count", () => {
  const p = claude.parse(stream("claude.jsonl"), "");
  assert.deepEqual(edits(p), [
    ["edit", true, true],
    ["edit", false, false],
  ]);
  assert.deepEqual(p.calls[0].paths, ["/private/tmp/w9r-sd-fx-claude-H9i0/hello.txt"]);
  assert.equal(p.costUsd, 0.0560599);
  assert.equal(p.initSkillsCount, 3);
  assert.deepEqual([p.finished, p.isError, p.numTurns], [true, false, 3]);
});

test("codex: calls from the session file, where the stream leaves out the blocked one", () => {
  const p = codex.parse(stream("codex.jsonl"), stream("codex.rollout.jsonl"));
  assert.deepEqual(edits(p), [
    ["edit", true, true],
    ["edit", false, false],
  ]);
  assert.deepEqual(p.calls[1].paths, ["/private/tmp/w9r-sd-fx-codex-CcVf/hello.txt"]);
  assert.deepEqual(p.tokens, { input: 34811, output: 197 });
  assert.deepEqual([p.finished, p.isError, p.costUsd], [true, false, null]);
  assert.deepEqual(
    codex.parse(stream("codex.jsonl"), "").calls,
    [],
    "the stream alone has no calls",
  );
});

test("codex: the session file is found by its thread id, and a missing one is no calls", async () => {
  const before = process.env.CODEX_HOME;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "w9r-sd-codex-"));
  process.env.CODEX_HOME = home;
  try {
    assert.equal(await codex.collect(stream("codex.jsonl"), "/proj"), "", "no sessions folder");
    const day = path.join(home, "sessions", "2026", "12", "24");
    fs.mkdirSync(day, { recursive: true });
    fs.writeFileSync(path.join(day, "rollout-other.jsonl"), "other");
    assert.equal(await codex.collect(stream("codex.jsonl"), "/proj"), "", "another thread's file");
    const thread = "01a2a8f7-9b0f-79b1-a5e6-83e7891051ab";
    fs.writeFileSync(path.join(day, `rollout-${thread}.jsonl`), stream("codex.rollout.jsonl"));
    const found = await codex.collect(stream("codex.jsonl"), "/proj");
    assert.equal(codex.parse(stream("codex.jsonl"), found).calls.length, 2);
    assert.equal(await codex.collect("", "/proj"), "", "a run that never started");
  } finally {
    if (before === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = before;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("codex: a trial can write only in its project and reaches none of the person's MCP servers", () => {
  const argv = codex.command("the task", "m", "/proj");
  const after = (flag) => argv[argv.indexOf(flag) + 1];
  assert.deepEqual([after("-s"), after("-C"), after("-m")], ["workspace-write", "/proj", "m"]);
  assert.equal(after("-c"), "mcp_servers={}");
  assert.equal(argv.at(-1), "the task");
});

test("grok: the denied write and the retry", () => {
  const p = grok.parse(stream("grok.jsonl"), "");
  assert.deepEqual(edits(p), [
    ["edit", true, true],
    ["edit", false, false],
  ]);
  assert.deepEqual(p.tokens, { input: 49117, output: 159 });
  assert.equal(p.finished, true);
});

test("opencode: tool parts of a session export", () => {
  const exported = {
    info: { cost: 0.0123 },
    messages: [
      { type: "user", text: "task" },
      {
        type: "assistant",
        content: [
          {
            type: "tool",
            name: "edit",
            state: { status: "error", input: { filePath: "src/a.ts" }, error: "Standards gate: x" },
          },
          {
            type: "tool",
            name: "read",
            state: {
              status: "completed",
              input: { filePath: ".agents/skills/w9r-data-standard/SKILL.md" },
              output: "…",
            },
          },
        ],
      },
    ],
  };
  const p = opencode.parse("", JSON.stringify(exported));
  assert.deepEqual(
    p.calls.map((c) => [c.tool, c.skill, c.isError]),
    [
      ["edit", null, true],
      ["skill", "w9r-data-standard", false],
    ],
  );
  assert.equal(p.costUsd, 0.0123);
});

test("a skill load is a Skill call, or any call that names a w9r skill's SKILL.md", () => {
  assert.equal(
    toCall("Skill", { skill: "plugin:w9r-service-standard" }, false, "").skill,
    "w9r-service-standard",
  );
  // OpenCode 2.6.7's skill tool names the skill as `id`
  assert.equal(
    toCall("skill", { id: "w9r-observability-standard" }, false, "").skill,
    "w9r-observability-standard",
  );
  const shell = toCall(
    "exec",
    'text(await tools.exec_command({cmd: "cat .agents/skills/w9r-data-standard/SKILL.md"}))',
    false,
    "",
  );
  assert.deepEqual([shell.tool, shell.skill], ["skill", "w9r-data-standard"]);
  assert.equal(toCall("Bash", { command: "ls" }, false, "").tool, "other");
});
