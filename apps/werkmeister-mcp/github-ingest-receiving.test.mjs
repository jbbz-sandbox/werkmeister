// SW-1593: `pr open` promises a wake from pushed GitHub events only while the daemon's loop receives them.

import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as tick } from "node:timers/promises";
import { startGithubIngest } from "./dist/github_ingest.js";

/** A loop whose polls settle only when the test says so. */
function start() {
  let settle;
  const source = { receive: () => new Promise((ok, fail) => (settle = { ok, fail })) };
  const loop = startGithubIngest(source, {
    watch: async () => ({ lines: [] }),
    track: (work) => work(),
    log: () => {},
    sleep: async () => {},
  });
  const poll = async (error) => {
    if (error) settle.fail(error);
    else settle.ok([]);
    await tick(0);
    return loop.receiving();
  };
  return { loop, poll };
}

test("receiving() follows the last poll: false before the first, true on success, false on failure", async () => {
  const { loop, poll } = start();
  assert.equal(loop.receiving(), false);
  assert.equal(await poll(), true, "an empty batch is a working queue");
  assert.equal(await poll(new Error("offline")), false);
  assert.equal(await poll(), true);
  loop.stop();
  assert.equal(loop.receiving(), false);
});

test("receiving() is false once the sign-in expired", async () => {
  const { loop, poll } = start();
  assert.equal(await poll(), true);
  const expired = Object.assign(new Error("refused"), { name: "IngestSignInExpired" });
  assert.equal(await poll(expired), false);
  assert.equal(loop.receiving(), false);
});
