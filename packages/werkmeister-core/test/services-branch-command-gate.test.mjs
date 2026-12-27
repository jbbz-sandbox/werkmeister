// SW-1604: nothing said beforehand that an autonomous run's gate refuses a branch-rewritten command; the person ran two full gates.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

const REPO = path.resolve(import.meta.dirname, "../../..");
const { services } = parse(fs.readFileSync(path.join(REPO, ".werkmeister/services.yaml"), "utf8"), {
  merge: true,
});

test("werkmeister-core's validate text asks for one pr open when an autonomous branch rewrites a gate command", () => {
  const text = services["werkmeister-core"].validate;
  const end = text.indexOf("(SW-1604)");
  assert.ok(end > 0, "the rule is there");
  const rule = text.slice(text.lastIndexOf("In an autonomous workspace", end), end);
  assert.match(
    rule,
    /rewrites a service's `test:` or the repo's `format:`, `lint:` or `release_check`/,
  );
  assert.match(rule, /finish the exercise and the PR file with what you can run/);
  assert.match(rule, /one `werkmeister pr open` in their own terminal, without `--detach`/);
  assert.match(rule, /no separate `pr gate --tests`/);
  assert.match(rule, /acceptance table.*`MANUAL`/);
  // `pr gate --tests` runs no release check, so a branch that rewrites only that still gets its test run.
  assert.match(rule, /only `release_check` is rewritten, your own `pr gate --tests` still runs/);
  assert.match(rule, /interactive workspace.*your own run is accepted/);
});
