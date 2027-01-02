// SW-1765: a PR-reconcile chat holds text the PR's author wrote, so every turn in it, not only the
// first, runs with writing and commands denied and the person's MCP servers left out. A fake `claude` records the arguments it was given.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { reconcileCommand } from "../dist/harness/claude/cli.js";
import { startTurn } from "../dist/harness/claude/session.js";
import { withSandboxHome } from "./fixtures.mjs";

// Fixture mode takes CLAUDE_BIN as given, so a missing fake never falls back to a real CLI.
process.env.WERKMEISTER_FIXTURE = "1";

/** The arguments `claude` got for one turn in `<home>/<folder>`; *lastMode* is the mode session s1 last ran in. */
const turnArgs = (folder, sessionId, lastMode, unattended) =>
  withSandboxHome(async (home) => {
    const cwd = path.join(fs.realpathSync(home), folder);
    fs.mkdirSync(cwd, { recursive: true });
    if (lastMode) {
      const project = path.join(
        process.env.HOME,
        ".claude",
        "projects",
        cwd.replace(/[^a-zA-Z0-9]/g, "-"),
      );
      fs.mkdirSync(project, { recursive: true });
      const line = { type: "user", sessionId: "s1", cwd, permissionMode: lastMode };
      fs.writeFileSync(path.join(project, "s1.jsonl"), `${JSON.stringify(line)}\n`);
    }
    const log = path.join(home, "args.txt");
    const bin = path.join(home, "claude");
    fs.writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$@" > '${log}'\n`, { mode: 0o755 });
    process.env.CLAUDE_BIN = bin;
    try {
      const opts = { wait: true, ...(unattended && { unattended: cwd }) };
      await startTurn(`limits:${folder}`, cwd, "hi", sessionId, null, opts);
    } finally {
      delete process.env.CLAUDE_BIN;
    }
    return fs.readFileSync(log, "utf8").trimEnd().split("\n");
  });

const DENIED = ["--strict-mcp-config", "--disallowedTools", "Bash,Edit,Write,NotebookEdit"];
const MODE = ["--permission-mode", "acceptEdits", "--output-format", "json"];
const RECONCILE = path.join("reconcile", "app-12");

/** A reconcile turn's arguments, with its deny list checked and cut to the whole tools it blocks. */
async function reconcileArgs(sessionId, lastMode) {
  const args = await turnArgs(RECONCILE, sessionId, lastMode);
  const at = args.indexOf("--disallowedTools") + 1;
  const deny = args[at].split(",");
  // The unattended floor under the block: a settings file that allows claude-send must not let PR text use it.
  assert.ok(deny.includes("mcp__plugin_werkmeister_werkmeister__claude-send"), args[at]);
  args[at] = deny.slice(0, 4).join(",");
  return args;
}

test("the first turn can't write or run commands", () =>
  assert.match(
    reconcileCommand("/d", "/d/ctx.md", "go"),
    / --strict-mcp-config --disallowedTools Bash Edit Write NotebookEdit --permission-mode acceptEdits --/,
  ));

test("nor can an unattended one, whatever that allows", async () => {
  const args = await turnArgs(RECONCILE, null, undefined, true);
  assert.ok(
    args[args.indexOf("--disallowedTools") + 1].startsWith(`${DENIED[2]},`),
    args.join(" "),
  );
  assert.ok(args.includes(DENIED[0]), args.join(" "));
});

test("nor can a new session in a reconcile folder", async () =>
  assert.deepEqual(await reconcileArgs(null), ["-p", ...DENIED, ...MODE, "hi"]));

test("nor can a resumed one", async () =>
  assert.deepEqual(await reconcileArgs("s1", "default"), [
    "-p",
    ...DENIED,
    ...MODE,
    "--resume",
    "s1",
    "hi",
  ]));

test("one that last ran in auto drops auto and keeps the same block", async () =>
  assert.deepEqual(await reconcileArgs("s1", "auto"), [
    "-p",
    ...DENIED,
    ...MODE,
    "--resume",
    "s1",
    "hi",
  ]));

test("a turn anywhere else keeps its arguments", async () => {
  assert.deepEqual(await turnArgs("ws", null), ["-p", ...MODE, "hi"]);
  assert.deepEqual(await turnArgs("ws", "s1", "default"), ["-p", ...MODE, "--resume", "s1", "hi"]);
  const auto = await turnArgs("ws", "s1", "auto");
  assert.equal(auto[auto.indexOf("--permission-mode") + 1], "auto");
  assert.ok(!auto[auto.indexOf("--disallowedTools") + 1].startsWith(DENIED[2]));
  assert.ok(!auto.includes(DENIED[0]));
});
