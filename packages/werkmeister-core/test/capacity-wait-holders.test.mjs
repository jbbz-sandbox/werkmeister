// SW-1529: a service start that waits for capacity says why, who holds the budget and how long at most
// when the wait starts, not only once it has given up, and one wait outlasts the 9-12 min seen in practice.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

const holder = {
  feature: "holder",
  workspace: "holder",
  startedAt: "2026-11-13T00:00:00Z",
  memory: 0,
  nanoCpus: 6e9,
};
const budget = { cpus: 6, memory: "4g" };
const opts = { containers: [holder], queue: ["mine:0:api"], config: { budget } };

/** Start `api` for the queued `mine`; *onPoll* gets the poll's number and every line printed so far. */
async function startMine(onPoll, waitMs) {
  const { admitServiceStart } = await import("../dist/lifecycle.js");
  const { readLeases } = await import("../dist/scheduler_state.js");
  const { withReporter } = await import("../dist/reporter.js");
  const lines = [];
  const reporter = { passthrough: false, emit: (e) => lines.push(e.msg ?? e.chunk) };
  let polls = 0;
  await withReporter(reporter, () =>
    admitServiceStart("mine", readLeases().mine.workspace, "api", {
      sleep: async () => onPoll(++polls, lines.join("\n")),
      ...(waitMs && { waitMs }),
    }),
  );
  return polls;
}

const gaveUp = (e) => e.code === "NO_CAPACITY";

test("a capacity wait names the holders and the longest wait before its first poll", async () => {
  let first;
  await withFixtureWorkspace(async () => {
    await assert.rejects(
      startMine((_, text) => {
        first ??= text;
      }, 60_000),
      gaveUp,
    );
  }, opts);
  assert.match(first, /Waiting for capacity to start api: position 1, up to 1 min/);
  assert.match(first, /running: holder \(6 CPUs/);
  assert.match(first, /this start needs 1 CPUs.*free 0 CPUs/);
  assert.doesNotMatch(first, /Exit 75/, "it has not exited");
});

test("a wait held only by the Mac's load says so, and that no workspace holds the budget", async () => {
  const platform = process.platform;
  const loadavg = os.loadavg;
  let first;
  await withFixtureWorkspace(
    async () => {
      try {
        Object.defineProperty(process, "platform", { value: "darwin" });
        os.loadavg = () => [177, 177, 177];
        syncBuiltinESMExports();
        await assert.rejects(
          startMine((_, text) => {
            first ??= text;
          }, 15_000),
          gaveUp,
        );
      } finally {
        Object.defineProperty(process, "platform", { value: platform });
        os.loadavg = loadavg;
        syncBuiltinESMExports();
      }
    },
    { ...opts, containers: [], config: { budget: { ...budget, host_load_mac: 48 } } },
  );
  assert.match(first, /no workspace holds the budget/);
  assert.match(first, /host load 177\.0 is over 48/);
});

test("a start admitted but not yet running is named as a holder", async () => {
  await withFixtureWorkspace(
    async () => {
      const { capacityWait } = await import("../dist/lifecycle.js");
      const { startingPath } = await import("../dist/scheduler_state.js");
      fs.mkdirSync(path.dirname(startingPath()), { recursive: true });
      fs.writeFileSync(
        startingPath(),
        JSON.stringify({ other: { cost: { cpus: 6, memory: 0 }, at: Date.now() } }),
      );
      const text = await capacityWait("mine", 1, null, { cpus: 1, memory: 0 });
      assert.match(text, /running: other \(6 CPUs, 0\.0 GiB, starting\)/);
      assert.doesNotMatch(text, /no workspace holds the budget/);
      // A Docker that can't be read: neither "nobody" nor "all free".
      process.env.WERKMEISTER_DOCKER_BIN = "false";
      const unread = await capacityWait("mine", 1, null, { cpus: 1, memory: 0 });
      assert.match(unread, /running: unknown, Docker can't be read, other \(6 CPUs/);
      assert.doesNotMatch(unread, /free/);
    },
    { ...opts, containers: [] },
  );
});

test("room that frees after 12 min is admitted in the same `feature up --service` wait", async () => {
  await withFixtureWorkspace(async (fx) => {
    const polls = await startMine((n) => {
      if (n !== 48) return; // 48 polls of 15 s
      const config = fs.readFileSync(fx.configFile, "utf8");
      const grown = config.replace(/cpus: 6\b/, "cpus: 12");
      assert.notEqual(grown, config, "the fixture's budget was found and grown");
      fs.writeFileSync(fx.configFile, grown);
    });
    assert.equal(polls, 48);
  }, opts);
});
