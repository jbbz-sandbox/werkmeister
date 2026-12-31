// SW-1729: on PR #1420 two full gate runs were stopped, because the automated review of the push found something to fix.

import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPrRulesMd } from "../dist/pr_rules.js";

for (const autonomous of [false, true])
  test(`rule 5 reruns the gate once the push's automated review is in (autonomous: ${autonomous})`, () => {
    const rule5 = buildPrRulesMd("", autonomous)
      .split("\n")
      .find((l) => l.startsWith("5. "));
    assert.match(rule5, /Before the push, run only the tests the fix reaches\./);
    assert.match(
      rule5,
      /After it, wait for the automated review of that commit \(.*?`gh pr checks <url>`.*?\), then run `werkmeister pr gate --tests` once\./,
    );
    // A headless `pr watch` wake is one turn: ending it to wait for a notice would leave the gate unrun.
    assert.match(
      rule5,
      /`pr watch` sends no wake for a clean review, so wait in this turn: run `gh pr checks <url> --watch` in the foreground/,
    );
    assert.match(
      rule5,
      /Run it again if it times out, or ends before the review's check is listed and finished for your commit \(`gh pr view <url> --json headRefOid`\), until 20 minutes after the push\./,
    );
    assert.match(rule5, /When the review finds something to fix, fix and push that first\./);
    assert.match(
      rule5,
      /A PR that gets no automated review \(the repo has none, or it skips drafts or docs-only PRs\): run it right after the push\./,
    );
    assert.match(rule5, /not in 20 minutes after the push: run it then, and say so/);
    assert.doesNotMatch(rule5, /Rerun the gate's tests after the push/);
  });
