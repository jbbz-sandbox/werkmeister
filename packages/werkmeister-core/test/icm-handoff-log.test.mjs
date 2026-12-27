// SW-1566: "ALL PASS" was the first option of a hand-off question, and was picked before the script had run.

import assert from "node:assert/strict";
import { test } from "node:test";
import { handoffLine } from "../dist/strategies/icm_templates.js";

test("a hand-off whose command writes a log asks only whether it ran, and reads the result from the log", () => {
  for (const line of [handoffLine("AskUserQuestion"), handoffLine()]) {
    assert.match(line, /writes a log/);
    assert.match(line, /only whether it finished, gave an error or was skipped/);
    assert.match(line, /never offers? the hoped-for result/);
    assert.match(line, /a missing log means it did not run/);
  }
});
