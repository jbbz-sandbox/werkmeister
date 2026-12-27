// SW-1601: the bugfix contracts ran the full gate in 02_fix, before the review in 03_exercise; each review fix wasted a 12-16 min run.

import assert from "node:assert/strict";
import { test } from "node:test";
import { ICM_TEMPLATES, templateFor } from "../dist/strategies/icm_templates.js";

const vars = {
  at: (n) => `../${n}`,
  repos: "`../../repo/`",
  restart: "r",
  standards: "",
  autonomous: false,
  group: [],
};
/** A step that starts the full gate as its own action, not one that only names it. */
const FULL_GATE = /(^|[^`\w])([Rr]e)?[Rr]un `werkmeister pr gate --tests`/;
const GATE_ONCE =
  /^Run `werkmeister pr gate --tests` once, after the last review round .*never while a review runs/;

for (const workType of ["bugfix", "incident"])
  for (const group of [[], ["SW-2"]]) {
    const name = `${workType}${group.length ? " (grouped)" : ""}`;
    const steps = (stage) =>
      templateFor(workType)
        .find((s) => s.name === stage)
        .contract({ ...vars, group }).process;

    test(`${name}: the fix stage runs no full gate and records none`, () => {
      const fix = steps("fix");
      for (const step of fix) assert.doesNotMatch(step, FULL_GATE);
      assert.ok(fix.some((s) => /full gate .*runs once, in the exercise stage/.test(s)));
      const record = fix.find((s) => s.startsWith("Write `output/fix.md`"));
      assert.doesNotMatch(record, /pr gate/);
    });

    test(`${name}: the exercise stage runs the full gate once, after the review, and records it`, () => {
      const ex = steps("exercise");
      const review = ex.findIndex((s) => s.startsWith("Review the diff:"));
      const gate = ex.findIndex((s) => GATE_ONCE.test(s));
      assert.ok(review >= 0 && gate > review, `review ${review}, gate ${gate}`);
      assert.equal(ex.filter((s) => FULL_GATE.test(s)).length, 1, "one step runs the gate");
      assert.match(ex[review], /not the full gate, which runs once below/);
      assert.match(
        ex[gate],
        /A code change made after the last review round .* gets a review of that delta,.* then the gate again/,
      );
      assert.match(
        ex[gate + 1],
        /`output\/exercise\.md`.*`pr gate --tests` result for each service/,
      );
    });
  }

test("no built-in work type runs the full gate before its review", () => {
  for (const workType of Object.keys(ICM_TEMPLATES)) {
    const steps = templateFor(workType)
      .filter((s) => s.name !== "propose")
      .flatMap((s) => s.contract(vars).process);
    const gate = steps.findIndex((s) => FULL_GATE.test(s));
    const review = steps.findIndex((s) => s.startsWith("Review the diff:"));
    if (gate >= 0) assert.ok(review >= 0 && gate > review, workType);
  }
});
