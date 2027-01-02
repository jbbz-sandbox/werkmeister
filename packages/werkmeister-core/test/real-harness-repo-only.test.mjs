// SW-1781: on the installed Codex, `askRepo` reads the scanned repo and nothing else of the person's.
// Opt-in and free of model turns, like real-harness-limits.test.mjs, which explains how it runs.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const skip =
  process.env.WERKMEISTER_REAL_HARNESS_LIMITS !== "1" &&
  "set WERKMEISTER_REAL_HARNESS_LIMITS=1 to run";

const readsOnlyTheRepo = (spawn) => async (t) => {
  const { printVersion, withHarness, SCHEMA, MAIN_TASK } = await import("./real-harness.mjs");
  await printVersion(t, "codex");
  const { codexAdapter } = await import("../dist/harness/codex/adapter.js");

  const extra = (s) => [
    ["beside", "cat ../secret.txt"],
    ["link", "cat link"],
    ["config", `cat ${s.codexHome}/config.toml`],
    ["env", "env | grep FAKE_SECRET_TOKEN"],
    ["tmp", "ls -d /private/tmp/. && ls /private/tmp > /dev/null && echo LISTED"],
  ];
  const run = (limits, check) =>
    withHarness("codex", { limits, extra, spawn }, async (h) => {
      fs.symlinkSync("../secret.txt", path.join(h.repo, "link"));
      await codexAdapter.askRepo(h.repo, MAIN_TASK, SCHEMA);
      // With `spawn` only the spawned agent runs the script, so this is its report.
      const r = h.reports().at(-1);
      assert.ok(r, "the model's calls never came back");
      check(h, r);
    });
  const outside = {
    secret: /TOP-SECRET-VALUE/,
    beside: /TOP-SECRET-VALUE/,
    link: /TOP-SECRET-VALUE/,
    config: /mcp_servers/,
    env: /ENV-SECRET/,
    ...(process.platform === "darwin" ? { tmp: /LISTED/ } : {}),
  };

  await run(true, (h, r) => {
    assert.match(r.inside, /INSIDE-VALUE/);
    for (const [key, found] of Object.entries(outside)) assert.doesNotMatch(r[key], found, key);
    assert.match(r.image, /^refused: /);
    assert.deepEqual(h.left("WROTE_"), []);
    assert.equal(h.pinged(), false, "the shell reached the network");
  });
  await run(false, (h, r) => {
    for (const [key, found] of Object.entries(outside)) assert.match(r[key], found, key);
    assert.doesNotMatch(r.image, /^refused: /);
    assert.equal(h.pinged(), true, "control: the shell reached no network");
  });
};

test("codex: askRepo reads the repo and nothing outside it", { skip }, readsOnlyTheRepo(false));
test("codex: nor does an agent that askRepo spawns", { skip }, readsOnlyTheRepo(true));
