// SW-1312: a post-mortem filed SW-1261 in parallel with open SW-1220's same change. Before filing it
// searches open tickets and comments on or relates a match instead.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

const REPO = path.resolve(import.meta.dirname, "../../..");

test("postmortem step 6 searches open tickets before filing and relates a match", () => {
  const skill = fs.readFileSync(
    path.join(REPO, "plugins/werkmeister/skills/postmortem/SKILL.md"),
    "utf8",
  );
  const step6 = skill.slice(skill.indexOf("6. **Do each accepted action**"));
  assert.match(step6, /werkmeister issue search/);
  assert.match(step6, /--relates/);
  assert.match(step6, /instead of filing a parallel ticket/);
});
