// SW-1330: the research/reproduce/scope grep also covers the sentences on each side of an insertion point.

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

const NEIGHBOURS =
  /For every insertion point, also grep tests and fixtures for the existing sentence before it and the sentence after it, not only the changed text: a test can pin the two as one string\./;

test("feature research, bugfix reproduce and refactor scope grep both neighbours of an insertion point", () => {
  for (const [wt, name] of [
    ["feature", "research"],
    ["bugfix", "reproduce"],
    ["refactor", "scope"],
  ]) {
    const steps = templateFor(wt)
      .find((s) => s.name === name)
      .contract(vars)
      .process.join("\n");
    assert.match(steps, NEIGHBOURS, `${wt}/${name}`);
  }
});
