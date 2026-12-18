// SW-1298: under with-temp-home --claude-token only the `claude` shim reads the token; claude's own
// tool calls must not see it, or a probe whose model runs `env` prints it. Needs a real, logged-in claude:
//   CLAUDE_CODE_OAUTH_TOKEN=… WERKMEISTER_REAL_CLAUDE=1 node --test test/claude-token-real.test.mjs

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { writeClaudeProbe, writeTempHomeWrapper } from "../dist/temp_home.js";

const REAL = process.env.WERKMEISTER_REAL_CLAUDE === "1";
const PROMPT =
  "Run exactly this one Bash command: env | grep -c CLAUDE_CODE_OAUTH_TOKEN  then reply with only the number it printed.";

function run(cmd, args) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => resolve({ code, out }));
  });
}

test("claude's Bash tool sees no CLAUDE_CODE_OAUTH_TOKEN under --claude-token", {
  skip: !REAL && "set WERKMEISTER_REAL_CLAUDE=1",
  timeout: 180_000,
}, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "claude-token-real-"));
  try {
    const { code, out } = await run("sh", [
      writeTempHomeWrapper(root),
      "--claude-token",
      "--no-wait",
      "sh",
      "-c",
      'cd "$HOME" && "$0" --model haiku --allowedTools "Bash(env)" "Bash(grep -c CLAUDE_CODE_OAUTH_TOKEN)" -- "$1"',
      writeClaudeProbe(root),
      PROMPT,
    ]);
    // The path ran: logged in, one Bash call, a number back.
    assert.equal(code, 0, out);
    assert.match(out, /is_error: false/);
    assert.match(out, /^denials: 0$/m);
    assert.match(out, /^result: 0$/m, out);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
