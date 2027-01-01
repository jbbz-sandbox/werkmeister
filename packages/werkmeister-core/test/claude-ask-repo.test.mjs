// A repo question's SDK options: isolated from every on-disk setting, plugin and MCP server. Never calls the SDK.

import assert from "node:assert/strict";
import os from "node:os";
import { test } from "node:test";

process.env.WERKMEISTER_FIXTURE = "1";
process.env.CLAUDE_BIN = "/nonexistent/claude";
const { askClaudeRepo, repoOptions } = await import("../dist/harness/claude/ask_repo.js");

const schema = { type: "object" };
const o = repoOptions("/repos/shop", schema);

test("loads no settings, plugins or MCP servers from disk", () => {
  assert.deepEqual(o.settingSources, []);
  assert.equal(o.strictMcpConfig, true);
  assert.equal(o.mcpServers, undefined);
  assert.deepEqual(o.plugins, []);
});

test("is read-only, scoped to the repo, on the pinned model", () => {
  assert.equal(o.cwd, "/repos/shop");
  assert.equal(o.model, "claude-opus-5-5");
  assert.deepEqual(o.tools, ["Read", "Glob", "Grep"]);
  assert.deepEqual(o.allowedTools, ["Read(./**)"]);
  assert.equal(o.permissionMode, "dontAsk");
  assert.deepEqual(o.outputFormat, { type: "json_schema", schema });
});

test("under WERKMEISTER_FIXTURE it runs the fake, never the SDK's own binary", () => {
  assert.equal(o.pathToClaudeCodeExecutable, "/nonexistent/claude");
});

test("a session that can't start is a WorkspaceError that says so", () =>
  assert.rejects(askClaudeRepo(os.tmpdir(), "q", schema), {
    name: "WorkspaceError",
    message: /^claude failed: /,
  }));
