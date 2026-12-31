// SW-1727: sw-1674's review rated two cases of a new command doing the wrong thing Nice to have, so they were left in.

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
  test(`${wt}/${name}: a concrete case of wrong behaviour is fixed as a Should fix, not left as Nice to have`, () => {
    const nice = templateFor(wt)
      .find((s) => s.name === name)
      .contract(vars)
      .process.join("\n")
      .split("\n")
      .find((l) => l.startsWith("   - **Nice to have**"));
    assert.match(
      nice,
      /This group never holds a finding with a concrete case where code this change adds does or prints the wrong thing, whatever the review called it: fix that as a \*\*Should fix\*\*, with a test that fails first\./,
    );
    // SW-1662's rule stands for the rest of the group.
    assert.match(nice, /: leave it as it is, however small the fix\./);
  });
