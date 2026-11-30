// SW-1217: a generated sentence naming changesets failed the first gate on repo-agnostic-contracts
// (SW-651), which nothing pointed at; werkmeister-core's validate text now names it.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";

const repo = new URL("../../../", import.meta.url);
const validate = parse(fs.readFileSync(new URL(".werkmeister/services.yaml", repo), "utf8"))
  .services["werkmeister-core"].validate;

test("core validate text sends toolchain words in generated text to QUALIFIED", () => {
  assert.ok(
    validate.includes(
      "Generated contract or `_shared/` text that names pnpm, biome, turbo or changesets must say it applies to that tool's repos, and the exact sentence goes on `QUALIFIED` in `packages/werkmeister-core/test/repo-agnostic-contracts.test.mjs`; run that test with the targeted files.",
    ),
  );
  const guard = fs.readFileSync(
    new URL("repo-agnostic-contracts.test.mjs", import.meta.url),
    "utf8",
  );
  assert.match(guard, /^const QUALIFIED = \[/m);
});
