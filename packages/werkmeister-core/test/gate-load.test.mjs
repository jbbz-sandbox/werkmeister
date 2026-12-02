// SW-1249: a failed gate row's rerun line and its closing load note read one load, the Docker VM's on macOS.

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
  testRow,
  VITEST_RPC_TIMEOUT,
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

test("runGate on macOS: a timeouts-only red row's rerun line and load note both read the VM's load (SW-1249)", async () => {
  const ws = icmWorkspace();
  try {
    const d = answer(
      deps([DIFF_API], { hostLoad: () => reading(0.1), vmLoad: async () => reading(90) }),
      API_EXEC,
      [{ code: 1, stdout: VITEST_RPC_TIMEOUT }],
    );
    const row = testRow(await onPlatform("darwin", () => gate(ws, d)));
    assert.match(row.detail, /failed under host load 90\.0 \(over 8\): rerun/);
    assert.equal(
      row.detail.split("\n").at(-1),
      // SW-1361: the Mac's beside it, each labelled.
      "Mac load 0.1 / 0.1 / 0.1 (1, 5, 15 min) on 4 cores; Docker VM load 90.0 / 90.0 / 90.0 (1, 5, 15 min) on 4 cores",
    );
  } finally {
    clean(ws);
  }
});

test("runGate on macOS: an unreadable VM load says so beside the Mac's, with no rerun line (SW-1249, SW-1361)", async () => {
  const ws = icmWorkspace();
  try {
    const d = answer(
      deps([DIFF_API], { hostLoad: () => reading(0.1), vmLoad: async () => null }),
      API_EXEC,
      [{ code: 1, stdout: VITEST_RPC_TIMEOUT }],
    );
    const row = testRow(await onPlatform("darwin", () => gate(ws, d)));
    assert.doesNotMatch(row.detail, /rerun/);
    assert.equal(
      row.detail.split("\n").at(-1),
      // SW-1361: said so, never the Mac's load passed off as the VM's.
      "Mac load 0.1 / 0.1 / 0.1 (1, 5, 15 min) on 4 cores; Docker VM load unreadable",
    );
  } finally {
    clean(ws);
  }
});
