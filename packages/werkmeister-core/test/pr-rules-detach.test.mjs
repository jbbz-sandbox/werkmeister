// SW-1563: Claude Code stops background jobs under low memory, so the contract's gate and open commands run detached.

import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPrRulesMd } from "../dist/pr_rules.js";

test("rule 3 gives the route that survives the session for `pr gate` and `pr open` (SW-1563)", () => {
  for (const autonomous of [false, true]) {
    const rule3 = buildPrRulesMd(".werkmeister/notes", autonomous)
      .split("\n")
      .find((l) => l.startsWith("3. **Gate.**"));
    for (const cmd of ["pr open --detach", "pr gate --tests --detach"])
      assert.ok(rule3.includes(`\`werkmeister ${cmd} > <absolute workspace path>/`), cmd);
    // No redirected form left that a stopped job takes down.
    assert.doesNotMatch(rule3, /werkmeister pr (open|gate( --tests)?) >/);
    assert.match(rule3, /give the same command again: it follows the run still going/);
  }
});
