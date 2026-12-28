// SW-1634: sw-1517's approved spec told readers to pass an optional `signal` to AbortSignal.any, which throws when it is left out.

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

test("feature spec runs each code sample with its optional values given and left out", () => {
  const steps = templateFor("feature")
    .find((s) => s.name === "spec")
    .contract(vars)
    .process.filter((p) => p.startsWith("When the change adds or edits generated or user-facing"));
  assert.equal(steps.length, 1);
  assert.match(
    steps[0],
    /A code sample in that text \(a standard, a doc, help text\) is run before the spec is approved, once with every optional value given and once with each left out; `spec\.md` names the command and its result\.$/,
  );
});
