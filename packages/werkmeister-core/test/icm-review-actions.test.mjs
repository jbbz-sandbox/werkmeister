// SW-1662: "Leave Nice to have findings as they are" sat mid-step; three runs fixed them anyway, and one of those fixes was a bug.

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
const REVIEWS = [
  ["feature", "implement"],
  ["refactor", "implement"],
  ["bugfix", "exercise"],
  ["incident", "exercise"],
];
/** The review step's lines after its first: one per group of findings. */
const groupLines = (wt, name) =>
  templateFor(wt)
    .find((s) => s.name === name)
    .contract(vars)
    .process.find((s) => s.startsWith("Review the diff:"))
    .split("\n")
    .slice(1);

test("every review step ends with one list line per group of findings, side by side", () => {
  for (const [wt, name] of REVIEWS) {
    const lines = groupLines(wt, name);
    assert.deepEqual(
      lines.map((l) => /^ {3}- \*\*(.+?)\*\*: /.exec(l)?.[1]),
      ["Must fix", "Should fix", "Nice to have"],
      `${wt}/${name}`,
    );
    assert.match(lines[0], /: fix every one in place\.$/, `${wt}/${name}`);
    assert.match(lines[2], /: leave it as it is, however small the fix\./, `${wt}/${name}`);
  }
});

test("false wording in the change's own text is fixed even when graded Nice to have, by rewording only", () => {
  const own =
    "shows the change's own docs, comments, help text or release entry state something false";
  for (const [wt, name] of REVIEWS) {
    const [, should, nice] = groupLines(wt, name);
    assert.ok(should.includes(own), `${wt}/${name}`);
    assert.ok(nice.includes(`The one exception is a finding that ${own}`), `${wt}/${name}`);
    assert.match(nice, /reword that text so it is true, and change no code for it/);
  }
});
