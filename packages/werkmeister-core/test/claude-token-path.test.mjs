// SW-1501: --claude-token kept its token file inside the temp HOME (a probe's own working directory) and left its path in
// the env claude's tools inherit, so a probe's model could read the person's OAuth token.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { writeTempHomeWrapper } from "../dist/temp_home.js";

process.env.WERKMEISTER_NO_WAIT = "1";
const TOKEN = "sk-ant-oat01-test-token";

/** A wrapper with a stub claude on PATH; *scratch* is the caller's TMPDIR. */
function setup(claude) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "claude-token-path-")));
  const stub = path.join(root, "stub");
  const scratch = path.join(root, "scratch");
  fs.mkdirSync(stub);
  fs.mkdirSync(scratch);
  fs.writeFileSync(path.join(stub, "claude"), `#!/bin/sh\n${claude}\n`, { mode: 0o755 });
  const env = {
    ...process.env,
    HOME: path.join(root, "real-home"),
    PATH: `${stub}:${process.env.PATH}`,
    TMPDIR: scratch,
    CLAUDE_CODE_OAUTH_TOKEN: TOKEN,
  };
  return {
    scratch,
    env,
    argv: (script) => ["--claude-token", "--no-wait", "sh", "-c", script],
    wrapper: writeTempHomeWrapper(root),
    done: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

test("a command claude starts sees neither the token, the token file's path nor the file under its HOME (SW-1501)", () => {
  // The stub drops the token from its tools' env, as the real claude does (claude-token-real.test.mjs, SW-1298).
  const s = setup(
    `[ "$CLAUDE_CODE_OAUTH_TOKEN" = ${TOKEN} ] && echo logged-in
env -u CLAUDE_CODE_OAUTH_TOKEN sh -c 'echo "tool env:"; env; echo "tool files:"; grep -rl ${TOKEN} "$HOME" "$TMPDIR"; echo end'`,
  );
  try {
    const r = spawnSync(s.wrapper, s.argv('echo "file=$WERKMEISTER_CLAUDE_TOKEN_FILE"; claude'), {
      encoding: "utf8",
      env: s.env,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^logged-in$/m, "the shim still logs claude in");
    const file = r.stdout.match(/^file=(\/.+)$/m)?.[1];
    assert.ok(file, r.stdout);
    const tool = r.stdout.slice(r.stdout.indexOf("tool env:"));
    assert.ok(!tool.includes(TOKEN), "the tool's env holds the token");
    assert.doesNotMatch(tool, /WERKMEISTER_CLAUDE_TOKEN_FILE/);
    assert.ok(!tool.includes(path.dirname(file)), `the tool's env names ${path.dirname(file)}`);
    assert.match(tool, /^tool files:\nend$/m, "no file under the temp HOME holds the token");
  } finally {
    s.done();
  }
});

test("the token file is 0600 in a 0700 folder of its own, outside the temp HOME, gone on exit (SW-1501)", () => {
  const s = setup("true");
  try {
    const r = spawnSync(
      s.wrapper,
      s.argv(
        'd=$(dirname "$WERKMEISTER_CLAUDE_TOKEN_FILE"); ls -ld "$d" "$WERKMEISTER_CLAUDE_TOKEN_FILE"; echo "dir=$d home=$HOME"',
      ),
      { encoding: "utf8", env: s.env },
    );
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^drwx------/m);
    assert.match(r.stdout, /^-rw-------/m);
    const [, dir, home] = r.stdout.match(/^dir=(.+) home=(.+)$/m);
    assert.ok(path.relative(home, dir).startsWith(".."), `${dir} is outside ${home}`);
    assert.deepEqual(fs.readdirSync(s.scratch), [], "the token folder and the temp HOME are gone");
  } finally {
    s.done();
  }
});

test("a signal removes the token folder too (SW-1501)", async () => {
  const s = setup("true");
  try {
    const child = spawn(s.wrapper, s.argv("echo up; sleep 60"), {
      env: s.env,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const closed = new Promise((resolve) => child.on("close", resolve));
    await new Promise((resolve) => child.stdout.once("data", resolve));
    assert.equal(fs.readdirSync(s.scratch).length, 2, "the temp HOME and the token folder");
    child.kill("SIGTERM");
    await closed;
    assert.deepEqual(fs.readdirSync(s.scratch), []);
  } finally {
    s.done();
  }
});
