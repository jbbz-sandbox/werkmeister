// SW-1339: static imports run before a probe's guard, so the guard goes first and the rest loads with await import().

import assert from "node:assert/strict";
import { test } from "node:test";
import { loadServices } from "../dist/config.js";
import { buildSandboxContextMd } from "../dist/harness/claude/claude_md.js";
import { templateFor } from "../dist/strategies/icm_templates.js";
import { withSandboxHome } from "./fixtures.mjs";

const vars = {
  at: (n) => `../${n}`,
  repos: "`../../repo/`",
  restart: "r",
  standards: "",
  autonomous: false,
  group: [],
};

const IMPORT_ORDER =
  /Put the guard first and load everything else after it with `await import\(\)`, the repo's test helpers above all: static imports run before the module body, so a helper that re-points HOME when it loads trips the guard \(SW-1339\)\./;

test("every ICM stage with the probe rule puts the guard before the imports", () => {
  for (const [wt, name] of [
    ["feature", "implement"],
    ["refactor", "implement"],
    ["bugfix", "reproduce"],
    ["bugfix", "exercise"],
  ]) {
    const steps = templateFor(wt)
      .find((s) => s.name === name)
      .contract(vars)
      .process.join("\n");
    assert.match(steps, IMPORT_ORDER, `${wt}/${name}`);
  }
});

test("werkmeister-context.md's probe form says it too", async () => {
  await withSandboxHome(async () => {
    const out = buildSandboxContextMd(
      "test",
      1,
      11100,
      11119,
      ["frontend"],
      loadServices(),
      "",
      {},
      ["frontend"],
      false,
      "/ws/.werkmeister/bin/with-temp-home",
    );
    assert.match(out, IMPORT_ORDER);
  });
});
