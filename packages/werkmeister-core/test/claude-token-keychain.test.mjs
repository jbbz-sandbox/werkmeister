// SW-1497: with-temp-home --claude-token read the token only from the env, so a person who keeps it in the macOS
// Keychain, as the host-script rule advises, still had to copy it through the clipboard. A stub `security` stands in
// for the Keychain: no test here reads a real one.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { writeTempHomeWrapper } from "../dist/temp_home.js";

process.env.WERKMEISTER_NO_WAIT = "1";
const KEYCHAIN_TOKEN = "sk-ant-oat01-keychain-token";
const USER = "probe-user";

/**
 * Run the wrapper on `sh -c 'claude && other'`. `security` logs its argv, then runs *security* (a shell body);
 * claude writes the token it sees to a file, never stdout, so any token in the output is the wrapper's.
 */
function run({ security, env = {} }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "claude-token-keychain-"));
  const stub = path.join(root, "stub");
  const calls = path.join(root, "security-calls");
  const seen = path.join(root, "claude-saw");
  fs.mkdirSync(stub);
  const write = (name, body) =>
    fs.writeFileSync(path.join(stub, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  write("security", `printf '%s\\n' "$*" >> '${calls}'\n${security}`);
  write("claude", `printf '%s' "\${CLAUDE_CODE_OAUTH_TOKEN:-}" > '${seen}'`);
  write("other", `env | grep -q '${KEYCHAIN_TOKEN}' && echo LEAK; echo other ran`);
  try {
    const r = spawnSync(
      writeTempHomeWrapper(root),
      ["--claude-token", "--no-wait", "sh", "-c", "claude && other"],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: path.join(root, "real-home"),
          PATH: `${stub}:${process.env.PATH}`,
          USER,
          CLAUDE_CODE_OAUTH_TOKEN: "",
          CLAUDECODE: "",
          ...env,
        },
      },
    );
    const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8") : null);
    return { ...r, calls: read(calls), claudeSaw: read(seen) };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("--claude-token with an empty CLAUDE_CODE_OAUTH_TOKEN logs claude in from the Keychain item, and never prints it", () => {
  const r = run({ security: `printf '%s\\n' '${KEYCHAIN_TOKEN}'` });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.calls, `find-generic-password -a ${USER} -s claude-code-oauth-token -w\n`);
  assert.equal(
    r.claudeSaw,
    KEYCHAIN_TOKEN,
    "claude got the Keychain token, without the trailing newline",
  );
  assert.match(r.stdout, /^other ran$/m);
  assert.doesNotMatch(
    r.stdout + r.stderr,
    new RegExp(KEYCHAIN_TOKEN),
    "not in the output, nor another command's env",
  );
});

test("--claude-token takes an exported CLAUDE_CODE_OAUTH_TOKEN over the Keychain, which it never reads", () => {
  const r = run({
    security: `echo '${KEYCHAIN_TOKEN}'`,
    env: { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-env-token" },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.claudeSaw, "sk-ant-oat01-env-token");
  assert.equal(r.calls, null, "security never ran");
});

test("--claude-token inside a Claude session never reads the Keychain: a probe there is the person's to run", () => {
  const r = run({ security: `echo '${KEYCHAIN_TOKEN}'`, env: { CLAUDECODE: "1" } });
  assert.equal(r.status, 2);
  assert.equal(r.calls, null, "security never ran");
  assert.match(r.stderr, /run it from your own terminal/);
  assert.equal(r.claudeSaw, null, "claude never ran");
});

test("--claude-token with no token in the env or the Keychain keeps the error, names the item, and hides security's own", () => {
  for (const security of [
    "echo 'security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.' >&2; exit 44",
    "exit 0",
  ]) {
    const r = run({ security });
    assert.equal(r.status, 2, security);
    assert.match(r.stderr, /--claude-token: export CLAUDE_CODE_OAUTH_TOKEN first/, security);
    assert.match(r.stderr, /Keychain item claude-code-oauth-token/, security);
    assert.doesNotMatch(r.stderr, /SecKeychainSearchCopyNext/, security);
    assert.equal(r.claudeSaw, null, `claude never ran: ${security}`);
    assert.equal(r.stdout, "", security);
  }
});
