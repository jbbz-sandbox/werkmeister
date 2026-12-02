// SW-1390: triage's Touches: comment lists the tests that import or call a symbol, never name matches.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

const REPO = path.resolve(import.meta.dirname, "../../..");
const skill = fs.readFileSync(
  path.join(REPO, "plugins/werkmeister/skills/triage/SKILL.md"),
  "utf8",
);

test("triage step 2.2 takes tests from imports and calls, not name matches", () => {
  const step = skill.slice(skill.indexOf("2. Symbols"), skill.indexOf("3. Graph age"));
  assert.match(step, /never take one in a test file/);
  assert.match(step, /`call_direct`, `call_via_one_caller`/);
  assert.match(step, /`rule: reference_edge`/);
  assert.match(step, /Drop `weak` hits with `rule: name_stem`/);
  assert.match(step, /grep -l "<module basename>" origin\/main/);
  assert.match(step, /never a grep for the symbol's name/);
});

test("the Touches: comment lists test files that import or call it, with no weak part", () => {
  const line = skill.split("\n").find((l) => l.includes("one comment `Touches:")) ?? "";
  assert.match(line, /tests: <test files that import or call it, step 2\.2>; graph commit <sha>/);
  assert.doesNotMatch(line, /weak:/);
});
