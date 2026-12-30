// SW-1686: reviews skipped the skill's missing-test rule and nothing showed it; CI then named the untested branches.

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

test("every review brief asks for each new branch of logic with its test, or none", () => {
  const reviews = Object.values(ICM_TEMPLATES)
    .flat()
    .flatMap((s) => s.contract(vars).process)
    .filter((s) => s.startsWith("Review the diff:"));
  assert.equal(reviews.length, 4, "feature, bugfix, incident and refactor each review");
  for (const review of reviews)
    assert.match(
      review,
      /Also add: "list each new branch of logic in the diff with the test that fails when it breaks, or 'none'; a 'none' is a \*\*Should fix\*\*"/,
    );
});
