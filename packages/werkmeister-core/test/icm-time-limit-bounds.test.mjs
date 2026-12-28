// SW-967: sw-888's research recommended a 10 s cap that, over 7 reads and a 90 s wait, passed the agent's 2 min Bash timeout.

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

test("feature research checks a recommended time limit against the bounds it races", () => {
  const step6 = templateFor("feature")[0].contract(vars).process[5];
  assert.match(step6, /^Write `output\/decisions\.md`/);
  assert.match(
    step6,
    /A recommended timeout, poll interval or wait cap is checked against every bound it races/,
  );
  assert.match(
    step6,
    /Write the worst-case sum beside the recommendation in `decisions\.md`; a sum past a bound means a different number\./,
  );
});
