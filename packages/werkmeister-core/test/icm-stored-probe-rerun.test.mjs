// SW-1404: a probe moved to stages/01_reproduce/output can't resolve its package imports there; 03_exercise says how to rerun it.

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

test("bugfix exercise step 2 reruns a stored probe from the package folder it was written in", () => {
  const step2 = templateFor("bugfix")
    .find((s) => s.name === "exercise")
    .contract(vars).process[1];
  assert.match(step2, /^Rerun the reproduction steps from `repro\.md` exactly\./);
  assert.match(step2, /`ERR_MODULE_NOT_FOUND`/);
  assert.match(
    step2,
    /copy it back into the package folder it was written in \(the path `repro\.md`'s command ran it from\), run it there with that same command, then delete the copy so the worktree stays clean/,
  );
});
