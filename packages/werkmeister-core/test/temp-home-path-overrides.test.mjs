// SW-1364: sandboxHome() follows WERKMEISTER_CONFIG_FILE before HOME, so a caller's exported override
// (env.sh exports the path ones) would aim a temp-HOME run at the real ~/.werkmeister. The wrapper drops them.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { writeTempHomeWrapper } from "../dist/temp_home.js";

import { resolverVars } from "./resolver-vars.mjs";

// SW-1408: the wrapper's unset list is checked against a scan of src, so a new path override fails here
// until the wrapper unsets it or it is exempted below with why.
/** Read with the caller's value on purpose, each with why that can't reach the real ~/.werkmeister. */
const EXEMPT = {
  WERKMEISTER_ROOT: "this build's own root, a code checkout the wrapper must keep so the CLI runs",
  WERKMEISTER_TEMP_HOME: "the wrapper sets it to its own temp HOME",
  WERKMEISTER_CLAUDE_TOKEN_FILE:
    "the wrapper sets it to a temp folder of its own with --claude-token",
};
const exempt = (v) => v in EXEMPT || v.endsWith("_BIN"); // *_BIN names an executable, not a home path

// The scan can't see these: CERTS_DIR is read by shell and compose only, REPOS_ROOT by env.sh only.
const EXPLICIT = ["WERKMEISTER_CERTS_DIR", "WERKMEISTER_REPOS_ROOT"];

// Each names a file or folder under the home, or one the caller's config points at.
const PATH_OVERRIDES = [
  ...new Set([
    ...resolverVars().filter((v) => v.startsWith("WERKMEISTER_") && !exempt(v)),
    ...EXPLICIT,
  ]),
].sort();

function run(args) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "temp-home-overrides-"));
  try {
    const caller = Object.fromEntries(PATH_OVERRIDES.map((v) => [v, `/caller/${v}`]));
    return spawnSync(writeTempHomeWrapper(root), ["--no-wait", ...args], {
      encoding: "utf8",
      env: { ...process.env, ...caller },
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("the scan sees the SW-1364 overrides, or it proves nothing (SW-1408)", () => {
  for (const known of [
    "WERKMEISTER_CONFIG_FILE",
    "WERKMEISTER_CACHE_FILE",
    "WERKMEISTER_SERVICES_YAML",
  ])
    assert.ok(PATH_OVERRIDES.includes(known), `scan missed ${known}`);
});

test("the caller's WERKMEISTER_CONFIG_FILE and other path overrides are unset in the command (SW-1364)", () => {
  const r = run(["env"]);
  assert.equal(r.status, 0, r.stderr);
  const names = r.stdout.split("\n").map((l) => l.slice(0, l.indexOf("=")));
  assert.deepEqual(
    PATH_OVERRIDES.filter((v) => names.includes(v)),
    [],
  );
});

test("the config the command resolves is under its temp HOME, whatever the caller exported (SW-1364)", () => {
  const config = path.resolve(import.meta.dirname, "../dist/config.js");
  const r = run([
    process.execPath,
    "--input-type=module",
    "-e",
    `const c = await import(${JSON.stringify(config)}); console.log(JSON.stringify({ home: process.env.HOME, config: c.configPath(), sandbox: c.sandboxHome() }))`,
  ]);
  assert.equal(r.status, 0, r.stderr);
  const { home, config: file, sandbox } = JSON.parse(r.stdout);
  assert.ok(file.startsWith(home + path.sep), `${file} under ${home}`);
  assert.ok(sandbox.startsWith(home + path.sep), `${sandbox} under ${home}`);
});
