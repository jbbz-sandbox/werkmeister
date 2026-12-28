// SW-1650: sw-1444 (a feature run) reworded a gate row; a test still expected the old words and failed the full gate.

import assert from "node:assert/strict";
import { test } from "node:test";
import { templateFor } from "../dist/strategies/icm_templates.js";

const vars = {
  at: (n) => `../${n}`,
  repos: "`../../repo/`",
  restart: "r",
  standards: "",
  autonomous: false,
  group: [],
};

for (const [workType, stage] of [
  ["bugfix", "fix"],
  ["feature", "implement"],
  ["refactor", "implement"],
])
  test(`${workType} ${stage} searches the tests for reworded text before the gate, in one rule`, () => {
    const text = templateFor(workType)
      .find((s) => s.name === stage)
      .contract(vars)
      .process.join("\n");
    const rule =
      /Before `pr gate --tests`, when the change rewords text a program prints or a value it exports, first search the tests for the old text and for readers of that value \(`git grep -nF '<old text>'`\) and update or run what matches; also run every test file that mocks or covers the touched command or module/g;
    assert.equal(text.match(rule)?.length, 1);
    assert.equal(text.match(/every test file that mocks or covers/g).length, 1);
  });
