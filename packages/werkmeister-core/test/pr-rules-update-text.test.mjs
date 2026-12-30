// SW-1697: `gh pr edit` stops on GitHub's Projects (classic) error, and the PR rules named no other way.

import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPrRulesMd } from "../dist/pr_rules.js";

test("the PR rules name one working way to update an open PR's text", () => {
  for (const autonomous of [false, true]) {
    const lines = buildPrRulesMd("", autonomous)
      .split("\n")
      .filter((l) => l.includes("gh api -X PATCH"));
    assert.equal(lines.length, 1);
    assert.match(
      lines[0],
      /`gh api -X PATCH repos\/<owner>\/<repo>\/pulls\/<n> -F body=@<file>`.*read the text back/,
    );
    assert.match(lines[0], /not `gh pr edit`/);
  }
});
