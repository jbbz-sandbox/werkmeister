// SW-1607: sw-1577's approved spec wrote a tracker label with no clear point; the label outlived its ticket joining another group.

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
const RULE = /When the change adds persisted state \(.*give each sequence that applies a test\./;
const ruleOf = (workType, stage) =>
  templateFor(workType)
    .find((s) => s.name === stage)
    .contract(vars)
    .process.map((s) => s.match(RULE)?.[0])
    .find(Boolean);

test("the feature spec says when stored state is cleared and walks it through later events", () => {
  const rule = ruleOf("feature", "spec");
  assert.ok(rule, "the spec stage has the rule");
  assert.match(rule, /a label or field written to an outside system, such as a tracker/);
  assert.match(rule, /list each write and each clear point/);
  assert.match(
    rule,
    /an item that changes after the write \(it joins a group, moves or is renamed\)/,
  );
  assert.doesNotMatch(rule, /\bthe fix\b/);
});

test("a feature that stores nothing says so in the spec", () => {
  const { process } = templateFor("feature")
    .find((s) => s.name === "spec")
    .contract(vars);
  assert.ok(process.some((s) => /stored state in `spec\.md`, or say the change adds none/.test(s)));
});

test("the bug pipeline's reproduce step carries the same text", () => {
  const rule = ruleOf("bugfix", "reproduce");
  assert.ok(rule, "the reproduce stage has the rule");
  assert.equal(rule, ruleOf("feature", "spec"));
});
