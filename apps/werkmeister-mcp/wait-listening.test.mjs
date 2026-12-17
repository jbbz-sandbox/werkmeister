// SW-1434: a test waits on the server's own "listening" line, not a fixed count of polls. Under host
// load a cold start took past the old 20 s bound and failed the werkmeister-core gate row.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";

import { waitForListening } from "../../packages/werkmeister-core/test/fixtures.mjs";

const child = (script) => spawn(process.execPath, ["-e", script]);

test("resolves once the server prints its listening line, however late", async () => {
  const c = child(
    'setTimeout(() => console.error("[x] listening on :1"), 300); setTimeout(() => {}, 5000)',
  );
  try {
    await waitForListening(c);
  } finally {
    c.kill("SIGKILL");
  }
});

test("rejects with the server's stderr when it exits before listening", async () => {
  const c = child('console.error("boom: EADDRINUSE"); process.exit(3)');
  await assert.rejects(
    waitForListening(c),
    /server exited \(code 3\) before listening:\nboom: EADDRINUSE/,
  );
});
