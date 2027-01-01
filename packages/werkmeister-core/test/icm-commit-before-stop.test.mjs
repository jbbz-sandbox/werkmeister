// SW-1783: a stage's output was deleted mid-stage and nothing of it was committed, so git could not restore it.

import assert from "node:assert/strict";
import { test } from "node:test";
import { askLine, handoffLine } from "../dist/strategies/icm_templates.js";

const COMMIT = /commit this stage's `output\/` on the record branch, each file by name/;

test("every stop for the person commits the stage's output first", () => {
  for (const text of [askLine("AskUserQuestion"), askLine(), askLine("AskUserQuestion", true)])
    assert.match(text, COMMIT);
});

test("a hand-off that has the person run something commits first too", () => {
  for (const tool of ["AskUserQuestion", undefined]) assert.match(handoffLine(tool), COMMIT);
});
