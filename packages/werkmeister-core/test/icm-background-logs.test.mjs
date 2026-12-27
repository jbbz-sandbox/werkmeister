// SW-1021: a background test, gate or `pr open` run names its log at once, and the record commit stages every gate log.
// SW-1288: the person gets a bare `tail -f` for their own terminal and `! tail -n 50` in-session, never `! tail -f`.

import assert from "node:assert/strict";
import { test } from "node:test";
import { buildPrRulesMd } from "../dist/pr_rules.js";
import { templateFor } from "../dist/strategies/icm_templates.js";

const vars = {
  at: (n) => `../${n}`,
  repos: "`../../repo/`",
  restart: "r",
  standards: "",
  autonomous: false,
  group: [],
};
const steps = (wt, name) =>
  templateFor(wt)
    .find((s) => s.name === name)
    .contract(vars)
    .process.join("\n");

const TAIL =
  /give the person the log's absolute path, a bare `tail -f <absolute log path>` line to follow it in their own terminal, and `! tail -n 50 <absolute log path>` for a quick look in this session .*; never run `tail -f` from your own Bash: it never returns/;
const BANG_FOLLOW = /! tail -f/;
const LOGS =
  /Each record commit after a gate run stages the gate's logs by name, `git -C <absolute workspace path> add '\.werkmeister\/logs\/gate-\*\.log'`.*never `git commit -a`/;

test("pr-rules rule 3 names the log, both tail lines and the gate logs in the record commit", () => {
  const rule3 = buildPrRulesMd("stages/04_propose/output/")
    .split("\n")
    .find((l) => l.startsWith("3. **Gate.**"));
  assert.match(rule3, TAIL);
  assert.doesNotMatch(rule3, BANG_FOLLOW);
  assert.match(rule3, LOGS);
});

test("every ICM test step says the same", () => {
  for (const [wt, name] of [
    ["feature", "implement"],
    ["refactor", "implement"],
    ["bugfix", "fix"],
    ["bugfix", "exercise"],
  ]) {
    const c = steps(wt, name);
    assert.match(c, TAIL, `${wt}/${name}`);
    assert.doesNotMatch(c, BANG_FOLLOW, `${wt}/${name}`);
    // SW-1601: the bugfix fix stage runs no gate, so it has no gate logs to stage.
    if (name !== "fix") assert.match(c, LOGS, `${wt}/${name}`);
  }
});
