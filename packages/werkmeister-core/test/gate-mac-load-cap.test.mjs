// SW-1389: a red row under Mac load asks for a rerun (SW-1361), so while the Mac stays busy a real
// regression could come back as exit 75 run after run. One Mac-load rerun per PR file; a pass clears it.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  API_EXEC,
  answer,
  clean,
  DIFF_API,
  deps,
  gate,
  icmWorkspace,
  REGISTRY,
} from "./gate-helpers.mjs";

/** Run *fn* with process.platform reading *platform*; execCheck reads it directly. */
async function onPlatform(platform, fn) {
  const real = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...real, value: platform });
  try {
    return await fn();
  } finally {
    Object.defineProperty(process, "platform", real);
  }
}

const reading = (l) => ({ load: [l, l, l], cores: 4 });
// Quiet before the row, busy (over 4 × 4 cores) when it ends.
const busyAtEnd = () => {
  let i = 0;
  return {
    hostLoad: () => reading(i++ ? 1000 : 0.5),
    vmLoad: async () => reading(0.5),
    sleep: async () => {},
  };
};
const quiet = {
  hostLoad: () => reading(0.5),
  vmLoad: async () => reading(0.5),
  sleep: async () => {},
};
const RED = [{ code: 1, stdout: "AssertionError: 1 !== 2\n# fail 1\n" }];

const run = (ws, host, result) =>
  onPlatform("darwin", () => gate(ws, answer(deps([DIFF_API], host), API_EXEC, result)));
const row = (g) => g.checks.find((c) => c.name === "test api");

test("pr gate: the second red row under Mac load stays red and keeps the load note (SW-1389)", async () => {
  const ws = icmWorkspace();
  try {
    const first = await run(ws, busyAtEnd(), RED);
    assert.equal(first.retry, true);
    const second = await run(ws, busyAtEnd(), RED);
    assert.notEqual(second.retry, true, "a second Mac-load rerun was asked for");
    const lines = row(second).detail.split("\n");
    assert.match(
      lines.at(-2),
      /^failed under Mac load 1000\.0 .*: not rerun, this PR file had its Mac-load rerun/,
    );
    assert.match(lines.at(-1), /^Mac load 1000\.0 /);
  } finally {
    clean(ws);
  }
});

test("pr gate: two red rows under Mac load in one run both get the run's rerun (SW-1389 review)", async () => {
  const ws = icmWorkspace();
  try {
    const services = {
      ...REGISTRY.services,
      lib: { ...REGISTRY.services.lib, test: "npm test -w lib" },
    };
    const both = [/diff --name-only/, { stdout: "apps/api/x.ts\npackages/lib/y.ts\n" }];
    // Busy once a row runs, quiet again by the next row's pre-row wait: each row ends red under Mac load.
    let busy = false;
    const host = {
      hostLoad: () => reading(busy ? 1000 : 0.5),
      vmLoad: async () => reading(0.5),
      sleep: async () => {
        busy = false;
      },
    };
    const d = answer(
      answer(deps([both], { ...host, services }), API_EXEC, RED),
      /^docker exec feat-lib sh -c npm test -w lib$/,
      RED,
    );
    const run0 = d.run;
    d.run = async (bin, args) => {
      const res = await run0(bin, args);
      if (bin === "docker" && args.includes("exec") && args.join(" ").includes("npm test"))
        busy = true;
      return res;
    };
    const g = await onPlatform("darwin", () => gate(ws, d));
    const red = g.checks.filter((c) => !c.ok).map((c) => c.name);
    assert.deepEqual(red.sort(), ["test api", "test lib"], red.join(", "));
    assert.equal(g.retry, true, "the run's one Mac-load rerun was spent on its first red row");
    const again = await run(ws, busyAtEnd(), RED);
    assert.notEqual(again.retry, true, "the rerun counted once, not per row");
  } finally {
    clean(ws);
  }
});

test("pr gate: a pass clears the Mac-load rerun count (SW-1389)", async () => {
  const ws = icmWorkspace();
  try {
    assert.equal((await run(ws, busyAtEnd(), RED)).retry, true);
    const green = await run(ws, quiet, [{ code: 0 }]);
    assert.equal(
      green.ok,
      true,
      green.checks
        .filter((c) => !c.ok)
        .map((c) => c.detail)
        .join("\n"),
    );
    assert.equal((await run(ws, busyAtEnd(), RED)).retry, true, "the count outlived a pass");
  } finally {
    clean(ws);
  }
});
