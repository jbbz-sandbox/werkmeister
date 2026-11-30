// SW-411: the bare `werkmeister-core` entry moved from sandbox.js to index.js, so sandbox.ts
// no longer re-exports pr_lifecycle.ts (an import cycle). Its API must not change.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import { test } from "node:test";

const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("the package root is dist/index.js", () => {
  assert.equal(pkg.main, "dist/index.js");
  assert.equal(pkg.types, "dist/index.d.ts");
  assert.equal(pkg.exports["."], "./dist/index.js");
});

test("the root still exports what sandbox.js re-exported, check-in, and sandbox's own API", async () => {
  // Self-reference by package name resolves through `exports["."]`, as an importer's would.
  const root = await import("werkmeister-core");
  const names = [
    // The pr_lifecycle facade sandbox.ts carried (its two types have no runtime value).
    "adoptPr",
    "autosquash",
    "callbackMessage",
    "closeOut",
    "gatePrs",
    "gateTests",
    "lifecycleOf",
    "newPr",
    "openPrs",
    "pushPrs",
    "readPrFiles",
    "refreshPrStatus",
    "runGate",
    "waitForHostLoadNow",
    "watchPrs",
    // Moved to check_in.ts.
    "checkInTriage",
    "waveRunning",
    // sandbox.ts's own.
    "listWorkspaces",
    "removeWorkspace",
    "getWorkspaceStatuses",
  ];
  for (const name of names) assert.equal(typeof root[name], "function", name);
});
