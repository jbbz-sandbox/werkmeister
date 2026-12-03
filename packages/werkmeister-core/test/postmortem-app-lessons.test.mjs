// SW-1410: post-mortems filed werkmeister-only names (spellings.test.ts, docs:gen) against the generic ICM
// templates, breaking SW-143, and the review sent them back as Must fix. A repo's names go in its services.yaml.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

const REPO = path.resolve(import.meta.dirname, "../../..");

test("postmortem rank 1 files an app-specific lesson against the repo's services.yaml", () => {
  const skill = fs.readFileSync(
    path.join(REPO, "plugins/werkmeister/skills/postmortem/SKILL.md"),
    "utf8",
  );
  const step6 = skill.slice(skill.indexOf("6. **Do each accepted action**"));
  const rank1 = step6.slice(0, step6.indexOf("2. **Standards edit:**")).replace(/\s+/g, " ");
  assert.match(rank1, /When the lesson names one repo's files, scripts or commands/);
  assert.match(
    rank1,
    /targets that repo's `\.werkmeister\/services\.yaml` `test:`\/`validate:` text or its archetype \(SW-143, SW-190\), not the generic ICM templates/,
  );
  assert.match(rank1, /before filing a change to generated contract text/);
  assert.match(
    rank1,
    /file the generic rule in neutral words and put the repo's names in its services\.yaml/,
  );
});
