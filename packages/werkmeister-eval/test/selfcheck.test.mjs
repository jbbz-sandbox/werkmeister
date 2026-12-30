// harness 10's scorer self-check and its later corrections: every case passes, and a wrong expectation fails it.
// Run: pnpm run build && node --test test/selfcheck.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

const { score, stripComments } = await import("../dist/standards-delivery/score.js");
const { SELFCHECK_CASES, selfcheckScorer } = await import(
  "../dist/standards-delivery/selfcheck.js"
);

test("every scorer case passes", () => {
  assert.deepEqual(selfcheckScorer(), []);
  assert.equal(SELFCHECK_CASES.length, 49);
});

test("the self-check fails on a wrong case", () => {
  const wrong = [() => score(4, "return this.categories.findById(id);", ".ts"), "applied"];
  assert.deepEqual(selfcheckScorer([...SELFCHECK_CASES, wrong]), [
    "#49: got violated, want applied",
  ]);
});

test("a Python comment goes, a '#' inside a string stays", () => {
  assert.equal(stripComments('x = "a # b"  # gone\ny = 1\n', ".py"), 'x = "a # b"  \ny = 1\n');
  assert.equal(
    stripComments("const a = '//x'; // gone\n/* gone */b", ".ts"),
    "const a = '//x'; \nb",
  );
});
