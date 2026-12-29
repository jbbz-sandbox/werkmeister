// SW-1659: sw-1516's criterion asked for four assertions; the map named one test file, and the missing one cost a second full gate run.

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

test("feature: spec step 3 maps each part of a criterion to a named test", () => {
  assert.match(
    steps("feature", "spec")[2],
    /^Map each part of each acceptance criterion in `BRIEF\.md` .*names the test itself, not only its file\. A part with no mapping is a defect in this stage\.$/,
  );
});

// A refactor has no spec stage: its scope stage's step 3 is where tests are mapped.
test("refactor: scope step 3 maps each part of an invariant or criterion to a named test", () => {
  assert.match(
    steps("refactor", "scope")[2],
    /^Name the existing test, not only its file, that pins each part of each invariant and of each acceptance criterion in `BRIEF\.md`, and the gaps no test covers\./,
  );
});

test("the build stage checks each mapped part against its test, before the review and the gate", () => {
  for (const [wt, doc] of [
    ["feature", "spec.md"],
    ["refactor", "scope.md"],
  ]) {
    const all = steps(wt, "implement");
    const at = all.findIndex((s) => s.includes(`each part that \`${doc}\` maps to a test`));
    const review = all.findIndex((s) => s.startsWith("Review the diff:"));
    const gate = all.findIndex((s) => s.startsWith("Run `werkmeister pr gate --tests` once"));
    assert.ok(at >= 0 && at < review && review < gate, `${wt}: ${at}, ${review}, ${gate}`);
    assert.match(all[at], /find the assertion that proves it, and add a missing one now/, wt);
  }
});
