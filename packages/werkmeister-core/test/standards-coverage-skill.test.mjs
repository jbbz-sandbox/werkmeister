// SW-1222: the standards-coverage skill asks Graphify, drops glob-covered files with the gate's matcher,
// reads every remaining file, and writes only its report.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

const REPO = path.resolve(import.meta.dirname, "../../..");
const skill = fs.readFileSync(
  path.join(REPO, "plugins/werkmeister/skills/standards-coverage/SKILL.md"),
  "utf8",
);
const step = (n) => skill.slice(skill.indexOf(`${n}. **`), skill.indexOf(`${n + 1}. **`));

test("without Graphify it says so and stops before writing anything", () => {
  assert.match(
    step(0),
    /say "standards-coverage needs the Graphify MCP connected and <owner\/name> indexed; it is not, so no report was written\." and stop/,
  );
});

test("the report flags a graph commitSha that differs from HEAD", () => {
  assert.match(step(1), /rev-parse HEAD/);
  assert.match(step(1), /`graph as of <commitSha>, HEAD at <sha>; only main is indexed`/);
});

test("standards and coverage come from `werkmeister standards match`, never by eye", () => {
  assert.match(step(2), /Run `werkmeister standards match --repo <checkout>` with no files/);
  assert.match(step(2), /Never read the standards config yourself/);
  assert.match(
    step(4),
    /Run `werkmeister standards match --repo <checkout> <every candidate file>` once/,
  );
});

test("Graphify is asked with skeleton: true and task_signatures never count as coverage", () => {
  assert.match(step(3), /`query_graph` with `skeleton: true`, `k: 30`/);
  assert.match(step(3), /`task_signatures` only add wording: they never count as coverage/);
  // a config miss can be a .yml file: the non-code filter keeps extensions the standard's globs name
  assert.match(step(3), /except the extensions that standard's own `applies_to` globs name/);
});

test("each remaining file is read and a miss records symbol, line and imports", () => {
  assert.match(step(5), /This step is required/);
  assert.match(step(5), /the symbol and `file:line`/);
  assert.match(step(5), /`graphify_imports_exports`/);
});

test("it writes only its report, with misses, false-positive counts and shared signals", () => {
  assert.match(skill, /It writes nothing but its report: no standard, glob or code edits\./);
  assert.match(skill, /`~\/\.werkmeister\/standards-coverage\/<repo>-<YYYY-MM-DD>\.md`/);
  for (const heading of ["### Misses", "### False positives (<n>)", "### Shared signals"]) {
    assert.ok(skill.includes(heading), heading);
  }
});
