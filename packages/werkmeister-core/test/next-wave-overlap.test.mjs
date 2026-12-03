// SW-1250: next-wave groups or sequences tickets whose impact sets share a file, instead of starting them in parallel.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

const REPO = path.resolve(import.meta.dirname, "../../..");
const skill = fs.readFileSync(
  path.join(REPO, "plugins/werkmeister/skills/next-wave/SKILL.md"),
  "utf8",
);

test("next-wave step 3 checks impact overlap before starting tickets in parallel", () => {
  const section = skill.slice(
    skill.indexOf("### Impact overlap"),
    skill.indexOf("### Assign the wave"),
  );
  assert.match(section, /the files on its triage `Touches:` comment/);
  assert.match(
    section,
    /Only for a candidate without one, and only when the Graphify MCP is connected, call `graphify_impact`/,
  );
  assert.match(section, /fall back to `git -C <repo checkout> grep -l <symbol> origin\/main`/);
  assert.match(section, /never start as separate parallel workspaces/);
  assert.match(section, /an `Overlap` column: the shared file and `sequenced`/);
  assert.match(section, /Tickets with no overlap start as before/);
});

// SW-1411: a triage group is already one candidate, so "grouped" never fired between two; and the Touches:
// comments need no MCP, so a Graphify outage no longer lets two tickets on one file start in parallel.
test("next-wave sequences overlapping candidates and still compares Touches: without Graphify", () => {
  const section = skill.slice(
    skill.indexOf("### Impact overlap"),
    skill.indexOf("### Assign the wave"),
  );
  assert.match(section, /Members of one triage group are already one candidate/);
  assert.match(section, /an overlap between separate candidates is \*\*sequenced\*\*/);
  assert.doesNotMatch(section, /\*\*grouped\*\*/);
  assert.match(
    section,
    /No Graphify MCP connected: still compare the candidates that have a `Touches:` comment, and use the `git grep` fallback/,
  );
  assert.match(section, /write `impact check partial: no Graphify MCP` above the wave table/);
  assert.doesNotMatch(section, /impact check skipped/);
});
