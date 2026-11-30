// SW-221: one .env reader. readEnvFile skips comments and blanks, splits at the first `=`,
// unquotes values, reads a missing file as empty, and its callers see unquoted values.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { leftOver, waitingPath } from "../dist/agent_state.js";
import { parseEnv, quoteEnvValue, readEnvFile } from "../dist/env_file.js";
import { readServicesFromWorkspace } from "../dist/lifecycle.js";

const dir = mkdtempSync(path.join(os.tmpdir(), "env-file-"));

test("readEnvFile unquotes values, splits at the first = and skips comments and blanks", () => {
  const file = path.join(dir, "a.env");
  writeFileSync(file, `# comment\n\nFEATURE="my-feat"\r\nSERVICES='a,b'\nX=a=b\nnoequals\n`);
  assert.deepEqual(readEnvFile(file), { FEATURE: "my-feat", SERVICES: "a,b", X: "a=b" });
});

test("a value quoteEnvValue wrote comes back as it was given", () => {
  for (const v of ['say "hi"', "cost $5 # note", "back\\slash", "it's", "plain"]) {
    assert.equal(parseEnv(`K=${quoteEnvValue(v)}`).K, v);
  }
});

test("readEnvFile: a missing file and a directory read as {}, other errors throw", () => {
  assert.deepEqual(readEnvFile(path.join(dir, "missing.env")), {});
  mkdirSync(path.join(dir, "a-dir"));
  assert.deepEqual(readEnvFile(path.join(dir, "a-dir")), {});
  writeFileSync(path.join(dir, "file"), "");
  assert.throws(() => readEnvFile(path.join(dir, "file", ".env")), { code: "ENOTDIR" });
});

test("callers read quoted FEATURE and SERVICES unquoted", () => {
  const ws = path.join(dir, "ws");
  mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
  writeFileSync(path.join(ws, ".env"), `FEATURE="my-feat"\nSERVICES='a,b'\n`);
  assert.deepEqual(readServicesFromWorkspace(ws), ["a", "b"]);

  // agent_state's featureOf, through leftOver: a waiter whose feature is queued is not left over.
  const home = path.join(dir, "home");
  mkdirSync(path.join(home, "scheduler"), { recursive: true });
  writeFileSync(path.join(home, "scheduler", "queue.json"), JSON.stringify(["my-feat"]));
  writeFileSync(waitingPath(ws), "{}");
  utimesSync(waitingPath(ws), new Date(0), new Date(0));
  const saved = process.env.WERKMEISTER_CONFIG_FILE;
  process.env.WERKMEISTER_CONFIG_FILE = path.join(home, "config.yaml");
  try {
    assert.equal(leftOver(ws), false);
  } finally {
    if (saved === undefined) delete process.env.WERKMEISTER_CONFIG_FILE;
    else process.env.WERKMEISTER_CONFIG_FILE = saved;
  }
});
