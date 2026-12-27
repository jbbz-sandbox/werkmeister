// SW-1585: sw-1556's person ran exercise.sh after review round 1; rounds 2 and 3 changed the code, so they ran it again.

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

test("every stage with person-only rows asks for them once, after the last review round", () => {
  for (const [wt, name] of [
    ["feature", "implement"],
    ["refactor", "implement"],
    ["bugfix", "exercise"],
  ]) {
    const { process } = templateFor(wt)
      .find((s) => s.name === name)
      .contract(vars);
    const rule = process.find((step) => step.includes("rows only a person can run"));
    assert.match(
      rule,
      /Ask for them once, after the last review round's fixes are in and the agent-run rows pass; ask earlier only when the result decides the design, and say so in the question\./,
      `${wt}/${name}`,
    );
    // The review step settles a Should fix by exercise; one only a person's row reaches must not force an early ask.
    assert.match(
      rule,
      /A \*\*Should fix\*\* that only such a row can settle stays `pending exercise` until then\./,
      `${wt}/${name}`,
    );
    assert.match(
      rule,
      /When a fix follows an answer, ask again only for the rows it reaches\./,
      `${wt}/${name}`,
    );
  }
});
