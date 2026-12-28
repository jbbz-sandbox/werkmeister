// SW-1090: close-out writes context.md after postmortem.md exists, so the skill reads the run's context from a command.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

const REPO = path.resolve(import.meta.dirname, "../../..");

test("postmortem's gather step reads the context snapshot and proposes rows from it", () => {
  const skill = fs.readFileSync(
    path.join(REPO, "plugins/werkmeister/skills/postmortem/SKILL.md"),
    "utf8",
  );
  const gather = skill
    .slice(skill.indexOf("1. **Gather.**"), skill.indexOf("2. **No problems"))
    .replace(/\s+/g, " ");
  assert.match(gather, /run `werkmeister workspace context`/);
  assert.match(
    gather,
    /Propose a problem row for each session with a compaction or a peak over 80% of its window/,
  );
  assert.match(gather, /A peak % of `—` was not read: say so, never count it as under 80%/);
});
