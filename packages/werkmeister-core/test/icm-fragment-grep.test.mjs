// SW-1413: sw-1403's and sw-1488's step 4 greps missed `.werkmeister/services.yaml`, whose `validate:` text restated the changed rule.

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

test("bugfix reproduce step 4 greps the repo's own registry fragment too", () => {
  const step4 = templateFor("bugfix")[0].contract(vars).process[3];
  assert.match(
    step4,
    /with one `git grep` across the whole repo \(`apps\/`, `packages\/`, tests, and the repo's own `\.werkmeister\/` fragment: `\.werkmeister\/services\.yaml`, its `validate:` text included\)/,
  );
});
