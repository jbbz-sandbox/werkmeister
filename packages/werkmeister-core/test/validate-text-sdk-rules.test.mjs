// SW-1041: two runs lost full test rows to docs:sdk (missing TSDoc and @example on new SDK exports)
// and to the plugin typecheck; werkmeister-core's validate text states both checks to run first.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";

const repo = new URL("../../../", import.meta.url);
const validate = parse(fs.readFileSync(new URL(".werkmeister/services.yaml", repo), "utf8"))
  .services["werkmeister-core"].validate;
const scripts = (pkg) =>
  JSON.parse(fs.readFileSync(new URL(`${pkg}/package.json`, repo), "utf8")).scripts;

test("core validate text states the SDK export rules and the fast checks before the full row", () => {
  assert.ok(
    validate.includes(
      "A new `werkmeister-core/sdk` export needs TSDoc on every member, nested object fields included, and an `@example` that imports from `werkmeister-core/sdk`; a result type need not be exported from the SDK and can stay on its module's own entry. Run `pnpm --filter werkmeister-core run docs:sdk` in the container before the full row, and when the change touches `plugins/werkmeister`, run `pnpm --filter werkmeister-plugin run typecheck` alone first too.",
    ),
  );
  // The two commands the sentence names exist.
  assert.ok(scripts("packages/werkmeister-core")["docs:sdk"]);
  assert.ok(scripts("plugins/werkmeister").typecheck);
});
