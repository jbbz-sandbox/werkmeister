// SW-1724: a question opened with a `!` command still to be typed came back "I ran it", and nothing had run.

import assert from "node:assert/strict";
import { test } from "node:test";
import { handoffLine } from "../dist/strategies/icm_templates.js";

for (const tool of ["AskUserQuestion", undefined])
  test(`a same-session ! command ends the turn with no question (question tool: ${tool ?? "none"})`, () => {
    const line = handoffLine(tool);
    assert.match(
      line,
      /A `!` command for this same session: say what it should print, then end the turn with no question/,
    );
    assert.match(line, /When the person replies, check the result yourself/);
    // The Stop hook asks for every proposed item, and that opened the second question.
    assert.match(
      line,
      /leave every open `status:` item as it is, and if a Stop hook asks for one, stop again/,
    );
  });

// A host script handed over as `! sh <path>` is a host check too: only one case may fit it.
// The second case takes everything else, so a step with no command (a setting in a web UI, a device) is asked too.
test("any other hand-off, a manual step or a device check included, keeps the question", () => {
  assert.match(
    handoffLine("AskUserQuestion"),
    /Any other hand-off \(a command for another terminal or machine, a manual step, or a browser, device or host check with no `!` command\): ask for its result through `AskUserQuestion`; the question must repeat/,
  );
  assert.match(
    handoffLine(),
    /Any other hand-off \(a command for another terminal or machine, a manual step, or a browser, device or host check with no `!` command\): ask for its result as one numbered block at the end of your reply; the question must repeat/,
  );
});

// Rule 3 has the agent offer a `! tail` line with each gate run; read as a hand-off, it would leave a PR approval unasked.
test("an optional ! line the agent doesn't wait on is no hand-off", () => {
  for (const line of [handoffLine("AskUserQuestion"), handoffLine()])
    assert.match(
      line,
      /in this file or another\. An optional `!` line you don't wait on, such as `! tail -n 50 <log>` for a quick look, is not a hand-off: ask as usual\./,
    );
});

test("a decision that rests on a same-session ! command does not bring the question back", () => {
  for (const line of [handoffLine("AskUserQuestion"), handoffLine()])
    assert.match(
      line,
      /When a decision rests on a hand-off, do that hand-off first, alone: a same-session `!` command as above, with no question, any other /,
    );
});
