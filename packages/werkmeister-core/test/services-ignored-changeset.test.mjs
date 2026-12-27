// SW-1527: sw-1352's research recommended a patch entry for werkmeister-plugin, which changesets ignores.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

const REPO = path.resolve(import.meta.dirname, "../../..");
const { services } = parse(fs.readFileSync(path.join(REPO, ".werkmeister/services.yaml"), "utf8"), {
  merge: true,
});

test("werkmeister-core's validate text gives a changesets-ignored package an empty changeset, except a user-visible dashboard change", () => {
  assert.match(
    services["werkmeister-core"].validate,
    /exception is a dashboard change that users see, which takes a `werkmeister` patch entry/,
  );
  assert.match(
    services["werkmeister-core"].validate,
    /only packages in `\.changeset\/config\.json` `ignore`.*`pnpm changeset add --empty`.*offers only that/,
  );
});
