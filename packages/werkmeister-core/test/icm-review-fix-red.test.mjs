// SW-1564: sw-1536's review-fix tests all passed first time: `feature up` had rebuilt dist/ with the fix in it.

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

test("every review step sees a review fix's new test fail before the fix is built", () => {
  for (const [wt, name] of [
    ["feature", "implement"],
    ["refactor", "implement"],
    ["bugfix", "exercise"],
  ]) {
    const review = templateFor(wt)
      .find((s) => s.name === name)
      .contract(vars)
      .process.find((p) => p.startsWith("Review the diff:"));
    assert.match(review, /container start can rebuild the packages/, `${wt}/${name}`);
    assert.match(review, /before the fix, in the already-running container/, `${wt}/${name}`);
    assert.match(review, /write the test before starting the container/, `${wt}/${name}`);
    const rule = review.indexOf("A container start can rebuild");
    assert.ok(
      rule < review.indexOf("Fix or leave each finding"),
      `${wt}/${name}: before the fixes`,
    );
  }
});
