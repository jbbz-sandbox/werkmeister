// SW-1737: sw-1715 changed one agent instruction; three other generated lines still said the opposite.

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
  ["feature", "research"],
  ["bugfix", "reproduce"],
])
  test(`${wt}/${name} searches all generated text for lines that contradict a changed instruction`, () => {
    const steps = templateFor(wt)
      .find((s) => s.name === name)
      .contract(vars)
      .process.filter((s) => s.includes("every route that runs it is a caller to check"));
    assert.equal(steps.length, 1);
    assert.match(
      steps[0],
      /When the change adds or edits an instruction for agents, search all generated text and hook messages for what the instruction is about, not for one sentence, and list each line that says the opposite and each case the new text matches or leaves out\./,
    );
  });
