// SW-1417: stage 01's Format run needs a container the run limits keep down; it defers to the fix stage's format step.

import assert from "node:assert/strict";
import { test } from "node:test";
import { RUN_LIMITS } from "../dist/run_start.js";
import { templateFor } from "../dist/strategies/icm_templates.js";

const vars = {
  at: (n) => `../${n}`,
  repos: "`../../repo/`",
  restart: "r",
  standards: "",
  autonomous: false,
  group: [],
};

test("reproduce step 2 defers Format to the fix stage when its container is not up", () => {
  const step2 = templateFor("bugfix")
    .find((s) => s.name === "reproduce")
    .contract(vars).process[1];
  assert.match(step2, /Run the repo's `Format:` command \(`werkmeister-context\.md`\) on it\./);
  assert.match(
    step2,
    /When that command runs in a container that is not up, don't start the container for it: the fix stage's format step runs it on the files you touched, the test included, once the container is up\. Note the deferral in `repro\.md`\./,
  );
});

test("the run limits stay as they are: Format alone never starts the container", () => {
  assert.match(
    RUN_LIMITS,
    /Run `werkmeister feature up` only when the gate, the exercise or a measurement needs the container/,
  );
});
