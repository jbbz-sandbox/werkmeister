// SW-1416: the review step names the vendored w9r-ponytail-review skill; a workspace initialised before it
// was vendored lacks the skill, so the brief still carries a grouped hand-review fallback.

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

test("every review step falls back to a grouped hand review and records the route", () => {
  for (const [wt, name] of [
    ["feature", "implement"],
    ["refactor", "implement"],
    ["bugfix", "exercise"],
    ["incident", "exercise"],
  ]) {
    // A grouped PR's changes are commits, so plain `git diff` would show the hand reviewer nothing.
    for (const [group, read] of [
      [[], "`git diff HEAD`"],
      [["SW-2"], "`git diff origin/main...HEAD`, `git diff HEAD`"],
    ]) {
      const steps = templateFor(wt)
        .find((s) => s.name === name)
        .contract({ ...vars, group })
        .process.join("\n");
      assert.ok(
        steps.includes(
          `if that skill is not available to you (an 'Unknown skill' reply), review the same changes by hand instead: read ${read} and each untracked file, group your findings as **Must fix**, **Should fix** and **Nice to have**, and say at the top of your report which route you took`,
        ),
        `${wt}/${name} group=${group.length}`,
      );
      assert.match(
        steps,
        /`review\.md` names the route the review took: the skill, or the hand review/,
        `${wt}/${name}`,
      );
      assert.match(steps, /run the `w9r-ponytail-review` skill/, `${wt}/${name}`);
    }
  }
});

test("no stage contract names the ponytail plugin's skills", () => {
  for (const wt of ["feature", "refactor", "bugfix", "incident", "spike"]) {
    for (const stage of templateFor(wt)) {
      const text = stage.contract({ ...vars, group: [] }).process.join("\n");
      assert.doesNotMatch(text, /ponytail:ponytail/, `${wt}/${stage.name}`);
      assert.doesNotMatch(text, /`ponytail` skill/, `${wt}/${stage.name}`);
    }
  }
});
