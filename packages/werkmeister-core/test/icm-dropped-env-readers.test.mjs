// SW-1414: sw-1403's fix dropped NODE_TEST_CONTEXT, which also turned off the CLI's Docker and telepresence test checks.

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

test("bugfix reproduce step 5 lists what each reader of a dropped env var or flag guards", () => {
  const step5 = templateFor("bugfix")[0].contract(vars).process[4];
  assert.match(step5, /^When the proposed fix branches on a predicate/);
  assert.match(
    step5,
    /When the proposed fix unsets, drops or overrides an env var or flag, list every place that reads it \(`git grep`\) and what each one guards, and settle each before the fix is decided: the proposed fix says how the change reaches each guard\./,
  );
});
