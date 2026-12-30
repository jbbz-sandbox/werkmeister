// SW-1693: one session ran all four stages and compacted mid-build; no human check suggested a new one.

import assert from "node:assert/strict";
import { test } from "node:test";
import { askLine } from "../dist/strategies/icm_templates.js";

const NEW_SESSION =
  /run `werkmeister workspace context` and read this session's `peak %`.* past about 60%, commit the record and offer to start the next stage in a new session/;

test("each human check offers a new session past about 60% of the context window", () => {
  assert.match(askLine("AskUserQuestion"), NEW_SESSION);
  assert.match(askLine(), NEW_SESSION);
});

test("the offer stands when the command has no figure for the session, as on OpenCode", () => {
  for (const tool of ["question", undefined])
    assert.match(askLine(tool), /shows no figure for this session \(.*\), make the offer anyway/);
});

test("the PR-file check of an autonomous run, which no stage follows, does not", () => {
  assert.doesNotMatch(askLine("AskUserQuestion", true), /workspace context/);
});
