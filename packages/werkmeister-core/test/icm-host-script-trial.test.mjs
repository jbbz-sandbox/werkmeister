// SW-1647: a host script tried only where node_modules exists failed on the person's first run.

import assert from "node:assert/strict";
import { test } from "node:test";
import { templateFor } from "../dist/strategies/icm_templates.js";

const steps = (wt, name) =>
  templateFor(wt)
    .find((s) => s.name === name)
    .contract({
      at: (n) => `../${n}`,
      repos: "`../../repo/`",
      restart: "r",
      standards: "",
      autonomous: false,
      group: [],
      questionTool: "AskUserQuestion",
    })
    .process.join("\n");

// The review comes first: the container can mount the Docker socket and the real home, which the wrapper doesn't block.
test("a host script is reviewed, then tried without node_modules, before the person gets it", () => {
  for (const [wt, name] of [
    ["feature", "implement"],
    ["refactor", "implement"],
    ["bugfix", "exercise"],
  ]) {
    const text = steps(wt, name);
    assert.match(
      text,
      /Before giving the person a host script, start a fresh subagent .* fix its \*\*Must fix\*\* findings\. Only then try it under the host's conditions: in the container, with a temporary `HOME` .*, from a copy of the files it needs with no `node_modules`/,
      `${wt}/${name}`,
    );
    assert.match(
      text,
      /review that fix before you try the script again\. Name each step that can't run there \(a browser, a login\) in the hand-off/,
      `${wt}/${name}`,
    );
  }
});
