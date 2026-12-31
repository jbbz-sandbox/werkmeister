// SW-1715: fixes for review comments on PRs #1423 and #1428 were pushed unreviewed, and each added a new bug.

import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPrRulesMd } from "../dist/pr_rules.js";

for (const autonomous of [false, true])
  test(`rule 5 has a code fix on an open PR reviewed before its push (autonomous: ${autonomous})`, () => {
    const rule5 = buildPrRulesMd("", autonomous)
      .split("\n")
      .find((l) => l.startsWith("5. "));
    assert.match(
      rule5,
      /Before you push a code fix on an open PR, have a fresh subagent review that fix's diff only/,
    );
    // The mcp and opencode harnesses have no subagents.
    assert.match(
      rule5,
      /With no subagents on your harness, review that diff yourself, and say so where the run records its review\./,
    );
    assert.match(
      rule5,
      /A rebase with no conflict, or a fix that only rewords text, needs no review\./,
    );
  });
