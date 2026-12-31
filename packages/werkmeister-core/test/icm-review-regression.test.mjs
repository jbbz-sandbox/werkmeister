// SW-1728: sw-1485's review ranked a break with an older installed CLI Nice to have, so it was left in.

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

for (const [wt, name] of [
  ["feature", "implement"],
  ["refactor", "implement"],
  ["bugfix", "exercise"],
  ["incident", "exercise"],
])
  test(`${wt}/${name}: a finding that the change broke something is at least a Should fix`, () => {
    const should = templateFor(wt)
      .find((s) => s.name === name)
      .contract(vars)
      .process.join("\n")
      .split("\n")
      .find((l) => l.startsWith("   - **Should fix**"));
    assert.match(
      should,
      /A finding that something which worked before the change now fails, with an older installed CLI included, is at least a \*\*Should fix\*\* and counts as a correctness defect\./,
    );
  });
