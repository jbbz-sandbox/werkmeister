// SW-1658: sw-1516 added `standards edit` and `standards pr` under a bare `standards` allow rule, so an unattended run could open a PR with no prompt.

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
const steps = (wt, name) =>
  templateFor(wt)
    .find((s) => s.name === name)
    .contract(vars).process;

const STEP =
  /^When this stage adds an allow rule or another pre-approved command, or adds a command, subcommand or action/;

test("every stage that adds a command checks it against the existing allow rules, in the existing step", () => {
  for (const [wt, name] of [
    ["feature", "spec"],
    ["feature", "implement"],
    ["refactor", "implement"],
    ["bugfix", "fix"],
  ]) {
    const hits = steps(wt, name).filter((s) => STEP.test(s));
    assert.equal(hits.length, 1, `${wt}/${name}: one step, not a second rule`);
    assert.match(
      hits[0],
      /for each new command, subcommand or action, name the existing allow rule that already matches it, or say that none does, after checking `AUTONOMOUS_RULES` and the other pre-approved lists/,
      `${wt}/${name}`,
    );
    assert.match(hits[0], /One that a rule matches is pre-approved/, `${wt}/${name}`);
  }
});
