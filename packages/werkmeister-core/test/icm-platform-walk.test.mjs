// SW-966: feature research walks each supported platform for a platform-gated change.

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

const WALK =
  "When the change touches code behind a `process.platform` check or any other OS-specific branch, or the ticket names one platform, `inventory.md` lists every platform the repo supports (as its docs state them; macOS, Linux and WSL when they say nothing), plus native Windows wherever the code can run there, and what the code does on each. Each platform where the ticket's problem also exists gets its own question in `decisions.md`.";

test("only feature research carries the platform walk, in its first step", () => {
  const steps = (wt, name) =>
    templateFor(wt)
      .find((s) => s.name === name)
      .contract(vars).process;
  assert.ok(steps("feature", "research")[0].endsWith(` ${WALK}`));
  for (const [wt, name] of [
    ["bugfix", "reproduce"],
    ["refactor", "scope"],
  ])
    assert.ok(!steps(wt, name).join("\n").includes(WALK), `${wt}/${name}`);
});
