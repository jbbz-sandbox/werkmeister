// SW-1750: sw-496's spec listed four results of a session lookup; the ones it missed cost three fix commits.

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

test("the feature spec lists every result a lookup can return, each with a test", () => {
  const steps = templateFor("feature")
    .find((s) => s.name === "spec")
    .contract(vars)
    .process.filter((s) => s.includes("looks something up and acts on the answer"));
  assert.equal(steps.length, 1);
  assert.match(
    steps[0],
    /list in `spec\.md` what the lookup can return: none, one, the one asked for, another one, several, and unknown because it failed or was not recorded\./,
  );
  assert.match(steps[0], /Give the result and a test for each/);
  assert.match(steps[0], /name each situation you leave out as out of scope/);
});
