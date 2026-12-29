// SW-1660: sw-1637 ran the full gate on an unpushed branch 7 commits behind main, then again after the rebase.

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

test("the gate step says an unpushed branch behind its base is rebased first", () => {
  for (const [wt, name] of [
    ["feature", "implement"],
    ["refactor", "implement"],
    ["bugfix", "exercise"],
  ]) {
    const gate = templateFor(wt)
      .find((s) => s.name === name)
      .contract(vars)
      .process.filter((s) => s.startsWith("Run `werkmeister pr gate --tests` once"));
    assert.equal(gate.length, 1, `${wt}/${name}`);
    assert.match(
      gate[0],
      /Before it, fetch the base and rebase a branch that is behind it and not pushed yet .*: `pr open` would rebase it and run the whole gate again\./,
      `${wt}/${name}`,
    );
    // An unattended run has no allow rule for `git merge`.
    assert.doesNotMatch(gate[0], /git -C <worktree> merge/, `${wt}/${name}`);
  }
});
