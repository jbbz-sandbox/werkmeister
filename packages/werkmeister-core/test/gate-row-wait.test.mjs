// SW-1400: gate_exec.ts counts a row's wait and gate_row_log.ts logs it, so a row's wait_ms crosses two modules.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { readPrFiles, runGate } from "../dist/pr_lifecycle.js";
import { withSandboxHome } from "./fixtures.mjs";
import { API_EXEC, answer, clean, DIFF_API, deps, icmWorkspace } from "./gate-helpers.mjs";

test("runGate: a row's wait for load is logged as its wait_ms, not as time it ran (SW-1400)", async () => {
  const ws = icmWorkspace();
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
  try {
    // A busy Mac for two reads, then a quiet one: two 15 s polls, which the stubbed sleep skips.
    const loads = [1000, 1000];
    const reading = (l) => ({ load: [l, l, l], cores: 4 });
    const d = answer(
      deps([DIFF_API], {
        hostLoad: () => reading(loads.shift() ?? 0.5),
        vmLoad: async () => reading(0.5),
        sleep: async () => {},
      }),
      API_EXEC,
      [{ code: 0 }],
    );
    await withSandboxHome(async (home) => {
      await runGate(ws, readPrFiles(ws)[0], d);
      const dir = path.join(home, "metrics");
      const rows = fs
        .readdirSync(dir)
        .flatMap((f) => fs.readFileSync(path.join(dir, f), "utf8").trimEnd().split("\n"))
        .map((l) => JSON.parse(l))
        .filter((e) => e.event === "gate.row");
      const waited = rows.filter((e) => e.wait_ms !== undefined);
      assert.deepEqual(
        waited.map((e) => [e.row, e.wait_ms, e.duration_ms]),
        [["test api", 30_000, 0]],
      );
    });
  } finally {
    Object.defineProperty(process, "platform", platform);
    clean(ws);
  }
});
