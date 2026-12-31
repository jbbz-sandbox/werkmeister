// SW-1707: sw-1688 told every harness to run a command that reads only Claude Code transcripts; the PR review caught it.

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
  test(`${wt}/${name} checks a command named in generated text on each harness that gets the text`, () => {
    const steps = templateFor(wt)
      .find((s) => s.name === name)
      .contract(vars)
      .process.filter((s) => s.includes("every route that runs it is a caller to check"));
    assert.equal(steps.length, 1);
    assert.match(
      steps[0],
      /When the change writes text that tells the agent to run a command or use a tool, check that it works on each harness that gets the text, and say in the text what the agent does where it doesn't\./,
    );
  });
