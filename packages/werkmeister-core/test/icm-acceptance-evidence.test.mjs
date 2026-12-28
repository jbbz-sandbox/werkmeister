// SW-1243: sw-955's criterion asked for a core `node --test` case; the fix stage reads repro.md, which never said so.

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
const contract = (name) =>
  templateFor("bugfix")
    .find((s) => s.name === name)
    .contract(vars);

test("reproduce writes each criterion's evidence into repro.md", () => {
  const c = contract("reproduce");
  assert.match(
    c.process.at(-1),
    /^Write `output\/repro\.md`: steps 1–7, an `## Acceptance evidence` list \(for each acceptance criterion in `BRIEF\.md`, the evidence it asks for: test kind, command, file\), and a proposed fix/,
  );
  assert.ok(c.outputs.includes("`output/repro.md`, with its `## Acceptance evidence` list"));
});

test("fix produces each item of the list, and exercise reads it", () => {
  const apply = contract("fix").process.filter((p) => p.includes("## Acceptance evidence"));
  assert.equal(apply.length, 1);
  assert.match(apply[0], /^Apply the fix `repro\.md` settled/);
  assert.match(
    apply[0],
    /Produce each item in its `## Acceptance evidence` list, of the kind and in the file it names/,
  );
  assert.ok(
    contract("exercise").inputs.some((i) =>
      i.endsWith("the reproduction steps and the `## Acceptance evidence` list"),
    ),
  );
});
