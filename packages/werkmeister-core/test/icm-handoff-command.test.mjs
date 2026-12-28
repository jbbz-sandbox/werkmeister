// SW-1621: the question dialog covers the reply, so "the command above", or one cut with an ellipsis, can't be run.

import assert from "node:assert/strict";
import { test } from "node:test";
import { handoffLine } from "../dist/strategies/icm_templates.js";

test("a hand-off question repeats the exact command and says where to run it", () => {
  for (const line of [handoffLine("AskUserQuestion"), handoffLine()]) {
    assert.match(line, /on its own line in your reply first, for copying,/);
    assert.match(line, /the question must repeat the exact, complete command/);
    assert.match(line, /never shortened or replaced by a pointer to the reply/);
    assert.match(line, /where to run it \(which machine, which terminal\)/);
    assert.doesNotMatch(line, /the question may repeat the command/);
    // SW-1407: a `!` command can't be run from the dialog, so the reply still carries it.
    assert.match(line, /never carries it alone/);
  }
});
