// SW-1583: sw-1503 reproduced a crash of `pnpm run docs:check` with a unit test on one function; the command still crashed after the fix.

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

test("bugfix reproduce step 1 runs the command the issue names, with a unit test only in addition", () => {
  const step1 = templateFor("bugfix")[0].contract(vars).process[0];
  assert.match(
    step1,
    /^Reproduce the failure\. When the issue names a command, run that command and record its failure; a unit test is in addition to it, never instead of it\./,
  );
  assert.match(step1, /when it can't run, say why in `repro\.md`\./);
  assert.match(
    step1,
    /When the issue names no command, reproduce against the running service or with a test\. Record the exact command and its output\./,
  );
});
