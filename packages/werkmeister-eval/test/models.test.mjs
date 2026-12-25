// The two weakest models: cheapest listed that answer; Claude always keeps harness 10's model.
// Run: pnpm run build && node --test test/models.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

const { pickModels, CLAUDE_CANDIDATES } = await import("../dist/standards-delivery/models.js");

const deps = (listed, failing = []) => {
  const probed = [];
  return {
    probed,
    list: async () => listed,
    probe: async (_h, m) => (probed.push(m), !failing.includes(m)),
  };
};

test("the two cheapest that answer, probing no more than needed", async () => {
  const d = deps(CLAUDE_CANDIDATES);
  assert.deepEqual(await pickModels("claude", d), ["claude-haiku-5-5", "claude-haiku-4-5"]);
  assert.deepEqual(d.probed, ["claude-haiku-5-5", "claude-haiku-4-5"]);
});

test("a candidate whose call fails is skipped", async () => {
  assert.deepEqual(await pickModels("claude", deps(CLAUDE_CANDIDATES, ["claude-haiku-5-5"])), [
    "claude-haiku-4-5",
    "claude-sonnet-5",
  ]);
  assert.deepEqual(await pickModels("codex", deps(["a", "b", "c"], ["a"])), ["b", "c"]);
});

test("claude keeps claude-haiku-4-5 even when two others come first", async () => {
  assert.deepEqual(await pickModels("claude", deps(["x", "y", "claude-haiku-4-5"])), [
    "x",
    "claude-haiku-4-5",
  ]);
});

test("one listed model gives one", async () => {
  assert.deepEqual(await pickModels("grok", deps(["grok-4.7"])), ["grok-4.7"]);
});
