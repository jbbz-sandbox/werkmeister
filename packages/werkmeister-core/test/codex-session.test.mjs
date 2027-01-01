// SW-384: Codex turns go through the shared runner as `codex exec [resume <id>]`,
// and the resume command reopens a session with the workspace token.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { withSandboxHome } from "./fixtures.mjs";

const { codexSendArgs, codexStartTurn, codexResumeCommand } = await import(
  "../dist/harness/codex/session.js"
);
const { turnStatus } = await import("../dist/harness/turn.js");

test("send args: new and resumed turns both pin the workspace-write sandbox", () => {
  assert.deepEqual(codexSendArgs("hi", null, null), [
    "exec",
    "--skip-git-repo-check",
    "-c",
    'sandbox_mode="workspace-write"',
    "--",
    "hi",
  ]);
  assert.deepEqual(codexSendArgs("hi", "abc-1", "gpt-6", true), [
    "exec",
    "resume",
    "abc-1",
    "--skip-git-repo-check",
    "--json",
    "-m",
    "gpt-6",
    "-c",
    'sandbox_mode="workspace-write"',
    "--",
    "hi",
  ]);
});

test("sendTurn with wait resumes by id in cwd through runTurn", async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "codex-turn-")));
  const bin = path.join(dir, "codex");
  const log = path.join(dir, "log.json");
  fs.writeFileSync(
    bin,
    `#!${process.execPath}
require("node:fs").writeFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }));
process.stdout.write('{"type":"turn.completed"}\\n');
`,
    { mode: 0o755 },
  );
  process.env.WERKMEISTER_FIXTURE = "1";
  process.env.CODEX_BIN = bin;
  try {
    const res = await codexStartTurn("codex-key", dir, "do it", "sess-9", null, { wait: true });
    assert.deepEqual(res, { denied: [] });
  } finally {
    delete process.env.CODEX_BIN;
  }
  const { argv, cwd } = JSON.parse(fs.readFileSync(log, "utf-8"));
  assert.deepEqual(argv.slice(0, 3), ["exec", "resume", "sess-9"]);
  assert.ok(argv.includes('sandbox_mode="workspace-write"'));
  assert.ok(!argv.some((a) => a.startsWith("--ignore-")));
  assert.equal(argv.at(-1), "do it");
  assert.equal(cwd, dir);
  assert.equal(turnStatus("codex-key").state, "done");
});

// SW-1539: the session holds a PR author's text, and the folder has no `.codex/hooks.json` gate.
test("a turn in a PR-reconcile folder stays read-only, as its first turn was", () =>
  withSandboxHome(async (home) => {
    const dir = path.join(home, "reconcile", "app-12");
    fs.mkdirSync(dir, { recursive: true });
    const bin = path.join(home, "codex");
    const log = path.join(home, "argv.json");
    fs.writeFileSync(
      bin,
      `#!${process.execPath}
require("node:fs").writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)));
`,
      { mode: 0o755 },
    );
    process.env.WERKMEISTER_FIXTURE = "1";
    process.env.CODEX_BIN = bin;
    try {
      await codexStartTurn("rec", dir, "go on", "sess-9", null, { wait: true });
    } finally {
      delete process.env.CODEX_BIN;
    }
    const argv = JSON.parse(fs.readFileSync(log, "utf-8"));
    assert.deepEqual(argv, [
      ...["exec", "resume", "sess-9", "--skip-git-repo-check", "--json"],
      ...["--ignore-user-config", "--ignore-rules", "--disable", "apps", "--disable", "plugins"],
      ...["--disable", "remote_plugin", "--disable", "browser_use"],
      ...["--disable", "browser_use_external", "--disable", "in_app_browser"],
      ...["--disable", "computer_use", "-c", "web_search=disabled"],
      ...["-c", "project_doc_max_bytes=0", "-c", "skills.include_instructions=false"],
      ...["--disable", "shell_tool", "--disable", "view_image"],
      ...["-c", 'sandbox_mode="read-only"', "--", "go on"],
    ]);
  }));

test("resume command: token prefix, resume <id>, model after the subcommand, quoted prompt", () => {
  // Quiet: the workspaces root, where VS Code opens one too, has no token.
  const launch = "WERKMEISTER_MCP_TOKEN=$(cat .werkmeister/token 2>/dev/null) codex";
  assert.equal(codexResumeCommand(null, null), launch);
  assert.equal(codexResumeCommand("abc", null), `${launch} resume 'abc'`);
  assert.equal(codexResumeCommand("x; id", null), `${launch} resume 'x; id'`);
  assert.equal(
    codexResumeCommand("abc", "gpt-6", "it's"),
    `${launch} resume -m 'gpt-6' 'abc' 'it'\\''s'`,
  );
  assert.equal(codexResumeCommand(null, "gpt-6"), `${launch} -m 'gpt-6'`);
});
