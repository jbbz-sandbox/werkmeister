// SW-1307: a change that opens a local endpoint states who can reach it, the calls it serves and how callers authenticate.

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
const steps = (name) =>
  templateFor("bugfix")
    .find((s) => s.name === name)
    .contract(vars).process;

const ENDPOINT =
  /When the change opens a socket, port, pipe or other local endpoint, the decision lists who can reach it \(the file mode or bind address, and whether a shared tmp, a container or another user can\), the calls it serves, as an allowlist, and how a caller authenticates, or why it doesn't need to\./;

test("01_reproduce asks it beside the proposed fix's predicates (step 5)", () => {
  assert.match(steps("reproduce")[4], ENDPOINT);
});

test("02_fix asks it and writes the answers into fix.md", () => {
  const step = steps("fix").find((s) => ENDPOINT.test(s));
  assert.ok(step, "02_fix has the endpoint check");
  assert.match(step, /Write the endpoint's three answers into `fix\.md`/);
});
