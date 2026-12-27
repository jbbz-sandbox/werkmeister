// SW-1584: sw-1556's approved clock listed its write and clear points but was shared by all items; it carried over to a later one.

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

test("bugfix reproduce asks what new state is keyed to and walks it through three sequences", () => {
  const { process } = templateFor("bugfix")
    .find((s) => s.name === "reproduce")
    .contract(vars);
  const rule = process.find((step) => step.includes("When the fix adds persisted state (a file"));
  assert.match(rule, /list each write and each clear point .* give each clear point a test\./);
  assert.match(rule, /say what the state is keyed to/);
  assert.match(
    rule,
    /before the decision is proposed, walk it through three sequences: a second item while the first holder still runs, a second holder after the first has expired, and an item that never clears\./,
  );
  assert.match(rule, /give each sequence that applies a test\./);
});
