// SW-1531: SW-778/779 named one file, SW-1460/1461 one function, and SW-930 documented SW-924/925; each ran side by side.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

const skill = fs.readFileSync(
  path.resolve(import.meta.dirname, "../../../plugins/werkmeister/skills/next-wave/SKILL.md"),
  "utf8",
);
const step3 = skill.slice(
  skill.indexOf("## 3. Pick the wave"),
  skill.indexOf("### Assign the wave"),
);

test("two tickets that name the same file or function overlap, whatever part of it they change", () => {
  assert.match(step3, /name the same file or function/);
  assert.doesNotMatch(step3, /Different functions in the same file are allowed in one wave/);
});

test("a docs ticket waits for the active ticket it documents, even when it ranks higher", () => {
  assert.match(step3, /docs ticket/);
  assert.match(step3, /"relates to" link/);
  assert.match(step3, /starting in this wave or in flight/);
  assert.match(step3, /even when it ranks higher/);
});

test("a candidate waits for a ticket already in flight, whichever of the two ranks higher", () => {
  assert.match(step3, /already in flight, the candidate waits, whatever its rank or kind/);
});

test("step 1 reads links from the tracker, since issue view prints none", () => {
  const step1 = skill.slice(skill.indexOf("## 1. Read"), skill.indexOf("## 2. Classify"));
  assert.match(step1, /issuelinks/);
});
