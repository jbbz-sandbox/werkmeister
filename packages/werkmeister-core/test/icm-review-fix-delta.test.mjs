// SW-1695: sw-1557's review fix added a permission check nobody reviewed; it refused a create it should allow.

import assert from "node:assert/strict";
import { test } from "node:test";
import { ICM_TEMPLATES } from "../dist/strategies/icm_templates.js";

const vars = {
  at: (n) => `../${n}`,
  repos: "`../../repo/`",
  restart: "r",
  standards: "",
  autonomous: false,
  group: [],
};
const LOGIC_FIX =
  /a review fix changes a refusal, a permission check or other branching logic \(wording, tests and one-line fixes are exempt\)/g;

test("every stage with a review has one delta rule, which covers a review fix that changes logic", () => {
  const stages = Object.values(ICM_TEMPLATES)
    .flat()
    .map((s) => s.contract(vars).process)
    .filter((p) => p.some((s) => s.startsWith("Review the diff:")));
  assert.equal(stages.length, 4, "feature, bugfix, incident and refactor each review");
  for (const steps of stages) {
    assert.equal(steps.join("\n").match(LOGIC_FIX)?.length, 1);
    const delta = steps.find((s) => s.match(LOGIC_FIX));
    const gate = steps.findIndex((s) => s.startsWith("Run `werkmeister pr gate --tests` once"));
    assert.ok(gate >= 0 && steps.indexOf(delta) <= gate, "the rule comes no later than the gate");
    assert.match(delta, /before the gate/);
    assert.match(delta, /a fresh subagent/);
    assert.match(delta, /with the same brief/);
    // The gate reads only the table, and a round is recorded after its fixes land.
    assert.match(delta, /as a new round, and update the table's row for that worktree/);
    assert.doesNotMatch(delta, /since the last recorded round/);
  }
});
