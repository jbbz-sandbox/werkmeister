// SW-1258: real-claude-permissions.test.mjs, opted in with no login, fails before any probe naming
// WM_CLAUDE_TOKEN; a failing probe shows claude's stdout. A stub CLAUDE_BIN stands in for claude.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const FILE = path.join(import.meta.dirname, "real-claude-permissions.test.mjs");
const AUTH_JSON =
  '{"type":"result","is_error":true,"result":"Invalid API key · Please run /login"}';

/** Run the real-claude file opted in, with its own HOME and a stub claude that logs and fails. */
async function runReal(env, seed = () => {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "real-claude-guard-"));
  const home = path.join(dir, "home");
  fs.mkdirSync(home);
  seed(home);
  const log = path.join(dir, "claude.log");
  const stub = path.join(dir, "claude");
  fs.writeFileSync(stub, `#!/bin/sh\necho ran >> '${log}'\necho '${AUTH_JSON}'\nexit 1\n`, {
    mode: 0o755,
  });
  const { NODE_TEST_CONTEXT, CLAUDE_CODE_OAUTH_TOKEN, ANTHROPIC_API_KEY, ...base } = process.env;
  const out = await promisify(execFile)(process.execPath, ["--test", FILE], {
    env: {
      ...base,
      HOME: home,
      // Its real-claude-* fixture folders land in *dir*, removed below.
      TMPDIR: dir,
      CLAUDE_BIN: stub,
      WERKMEISTER_REAL_CLAUDE: "1",
      ...env,
    },
  }).then(
    (r) => ({ code: 0, text: r.stdout + r.stderr }),
    (e) => ({ code: e.code, text: e.stdout + e.stderr }),
  );
  const ran = fs.existsSync(log);
  fs.rmSync(dir, { recursive: true, force: true });
  return { ...out, ran };
}

test("SW-1258: no token and no login under HOME fails naming WM_CLAUDE_TOKEN, before claude runs", {
  // loggedIn() counts darwin as logged in: its login is in the Keychain, not a HOME file.
  skip: process.platform === "darwin" && "macOS keeps the login in the Keychain",
}, async () => {
  for (const env of [{}, { CLAUDE_CODE_OAUTH_TOKEN: "" }]) {
    const r = await runReal(env);
    assert.notEqual(r.code, 0, r.text);
    assert.match(r.text, /WM_CLAUDE_TOKEN is empty: set it \(claude setup-token\) and rerun/);
    assert.equal(r.ran, false, "claude was spawned");
  }
});

test("SW-1258: a token, an API key or a credentials file under HOME passes the check, and a failed probe shows claude's stdout", async () => {
  for (const [label, env, seed] of [
    ["token", { CLAUDE_CODE_OAUTH_TOKEN: "x" }, undefined],
    ["api key", { ANTHROPIC_API_KEY: "x" }, undefined],
    [
      "credentials",
      {},
      (home) => {
        fs.mkdirSync(path.join(home, ".claude"));
        fs.writeFileSync(path.join(home, ".claude", ".credentials.json"), "{}");
      },
    ],
  ]) {
    const r = await runReal(env, seed);
    assert.notEqual(r.code, 0, r.text);
    assert.equal(r.ran, true, `${label}: claude ran`);
    assert.doesNotMatch(r.text, /WM_CLAUDE_TOKEN is empty/, label);
    assert.ok(r.text.includes("Invalid API key"), `${label}: stdout in the failure\n${r.text}`);
  }
});
