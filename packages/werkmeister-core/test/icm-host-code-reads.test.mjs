// SW-1688: sw-1651's launcher ran git in other workspaces; seven review rounds each patched one more way to subvert it.

import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPrRulesMd } from "../dist/pr_rules.js";
import { ICM_TEMPLATES, templateFor } from "../dist/strategies/icm_templates.js";

const vars = {
  at: (n) => `../${n}`,
  repos: "`../../repo/`",
  restart: "r",
  standards: "",
  autonomous: false,
  group: [],
};
const HOST_READS =
  /When host code \(.*?\) reads or runs anything in a folder a workspace or its containers can write, first list what they control there.*? look for a way that runs nothing in it/;
const SAME_KIND =
  /When two review rounds in a row find the same kind of problem in the same code, stop patching and ask the person whether to keep, change or remove that part/;

for (const [workType, stage] of [
  ["feature", "research"],
  ["bugfix", "reproduce"],
  ["incident", "reproduce"],
])
  test(`${workType}: the ${stage} stage checks host code that reads a workspace folder`, () => {
    const text = templateFor(workType)
      .find((s) => s.name === stage)
      .contract(vars)
      .process.join("\n");
    assert.match(text, HOST_READS);
    assert.match(text, /Record both in this stage's output/);
  });

test("every review step stops at a repeated finding and compares a changed refusal with the base build", () => {
  const reviews = Object.values(ICM_TEMPLATES)
    .flat()
    .flatMap((s) => s.contract(vars).process)
    .filter((s) => s.startsWith("Review the diff:"));
  assert.equal(reviews.length, 4, "feature, bugfix, incident and refactor each review");
  for (const review of reviews) {
    assert.match(review, SAME_KIND);
    assert.match(
      review,
      /If the change alters a check that refuses things \(a guard, a hook, a permission rule\), add to the first round's brief: "compare the built check with the base build over many commands, and list what the base refuses and the branch allows"/,
    );
  }
});

test("PR rule 5 applies both checks to a fix made after the PR opened", () => {
  const rule5 = buildPrRulesMd("")
    .split("\n")
    .find((l) => l.startsWith("5. "));
  assert.match(rule5, HOST_READS);
  assert.match(rule5, SAME_KIND);
});
