// SW-1473: sw-1458 changed refreshPrStatus's call arguments, missed the apps/cli vitest test that mocks
// werkmeister-core and pins them, and lost a gate run. werkmeister-core's research stage text names that grep.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";
import { serviceStageText } from "../dist/archetypes.js";

const repo = new URL("../../../", import.meta.url);
const core = parse(fs.readFileSync(new URL(".werkmeister/services.yaml", repo), "utf8")).services[
  "werkmeister-core"
];

test("core research stage text sends a changed core call to the CLI tests that mock werkmeister-core", () => {
  // serviceStageText throws on an over-long or headed entry, which would break every init of this repo.
  const research = serviceStageText("werkmeister-core", core, {}).research?.text ?? "";
  for (const part of [
    `git grep -l 'vi.mock("werkmeister-core' -- 'apps/*/src/**/__tests__/*'`,
    "toHaveBeenCalledWith(",
    "toHaveBeenLastCalledWith",
    ".mock.calls",
    "as a test that must change",
  ])
    assert.ok(research.includes(part), `research text names ${part}`);
  // The pin sw-1458 missed is still spelled the way the text says to look for it.
  const pr = fs.readFileSync(new URL("apps/cli/src/commands/__tests__/pr.test.ts", repo), "utf8");
  assert.match(pr, /vi\.mock\("werkmeister-core"/);
  assert.match(pr, /expect\(refreshPrStatus\)\.toHaveBeenCalledWith\(/);
});
