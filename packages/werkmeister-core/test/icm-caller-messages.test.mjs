// SW-1734: sw-1712's caller list missed a fixed closing line that became false once the refresh could be skipped.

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

test("bugfix/reproduce lists each caller message that a 'did not happen' result makes untrue", () => {
  const steps = templateFor("bugfix")
    .find((s) => s.name === "reproduce")
    .contract(vars)
    .process.filter((s) => s.startsWith("List every other caller of the function"));
  assert.equal(steps.length, 1);
  assert.match(
    steps[0],
    /When the fix adds a "this didn't happen" result \(a skip, a `false`\), also list each message a caller prints after the call that assumes it did happen, up to the CLI command's closing line\./,
  );
});
