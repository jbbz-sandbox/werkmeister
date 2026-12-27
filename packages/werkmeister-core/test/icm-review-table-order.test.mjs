// SW-1575: read in order, the review step ran the gate before review.md had the table the gate reads.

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

test("the review step appends the results table before it names the rerun", () => {
  for (const [wt, name, rerun] of [
    ["feature", "implement", "rerun only the test files"],
    ["refactor", "implement", "rerun only the test files"],
    ["bugfix", "exercise", "rerun `werkmeister pr gate --tests`"],
  ]) {
    const review = templateFor(wt)
      .find((s) => s.name === name)
      .contract(vars)
      .process.find((p) => p.startsWith("Review the diff:"));
    const table = review.indexOf("| criterion | result | evidence |");
    assert.ok(table > 0 && table < review.indexOf(rerun), `${wt}/${name}`);
    assert.equal(
      review.split("| criterion | result | evidence |").length,
      2,
      `${wt}/${name}: once`,
    );
    assert.match(review, /before the gate run that follows the last round/, `${wt}/${name}`);
  }
});
