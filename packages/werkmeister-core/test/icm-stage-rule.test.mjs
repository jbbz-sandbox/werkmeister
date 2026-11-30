// SW-1176: one ICM stage rule (icm_stage.ts). sandbox's icmStage and metrics' workspaceBindings
// name the same stage, and metrics.js loads without sandbox.js (it is on every hook's path).

import assert from "node:assert/strict";
import * as fs from "node:fs";
import { registerHooks } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

// Recorded before anything from dist/ loads, so the metrics import below is seen whole.
const resolved = [];
registerHooks({
  resolve(specifier, context, next) {
    const r = next(specifier, context);
    resolved.push(r.url);
    return r;
  },
});
const { workspaceBindings } = await import("../dist/metrics.js");
const loadedByMetrics = [...resolved];
const { icmStage } = await import("../dist/sandbox.js");

test("metrics.js resolves no sandbox.js", () => {
  assert.ok(loadedByMetrics.some((u) => u.endsWith("/dist/metrics.js")));
  assert.deepEqual(
    loadedByMetrics.filter((u) => u.endsWith("/sandbox.js")),
    [],
  );
});

test("icmStage and workspaceBindings name the same stage", async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "icm-stage-rule-"));
  const stage = (name, files) => {
    const out = path.join(ws, "stages", name, "output");
    fs.mkdirSync(out, { recursive: true });
    for (const f of files) fs.writeFileSync(path.join(out, f), "x\n");
  };
  stage("01_research", ["inventory.md"]);
  stage("02_spec", ["spec.md"]);
  stage("03_implement", [".gitkeep"]);
  stage("04_propose", []);
  assert.deepEqual(await icmStage(ws), { index: 3, total: 4, name: "implement" });
  assert.equal(workspaceBindings(ws).stage, "03_implement");
});
