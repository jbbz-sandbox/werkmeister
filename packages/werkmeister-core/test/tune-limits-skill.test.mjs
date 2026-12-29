// SW-1504: the tune-limits skill edits a person's services.yaml, so its approval rule and step order are pinned.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

const REPO = path.resolve(import.meta.dirname, "../../..");
const read = (file) => fs.readFileSync(path.join(REPO, file), "utf8");
const skill = () => read("plugins/werkmeister/skills/tune-limits/SKILL.md");
const flat = (s) => s.replace(/\s+/g, " ");

test("the steps are in order", () => {
  assert.deepEqual(
    [...skill().matchAll(/^## \d\. (\S+)/gm)].map((m) => m[1]),
    ["Collect", "Read", "Propose", "Ask", "Apply", "Re-check", "Finish"],
  );
});

test("only approved values are written, and the apply step recreates containers", () => {
  const text = flat(skill());
  assert.match(text, /Write only values the person approved/);
  assert.match(text, /No answer, an error or no way to ask: write nothing/);
  assert.match(text, /`git diff` must show exactly the approved values/);
  assert.match(text, /werkmeister feature up <feature>/);
  // `restart` keeps the old compose.yml, so the re-check would read unchanged limits
  assert.doesNotMatch(text, /werkmeister feature restart/);
});

test("OOM kills are checked before the apply and after it", () => {
  const [before, after] = skill().split("## 6. Re-check");
  for (const check of ["{{.State.OOMKilled}}", "memory.events", "docker logs"])
    assert.ok(before.includes(check), check);
  assert.match(flat(after), /the three OOM checks of step 1/);
});

test("a proposal cannot shrink an OOM-killed service or reach outside this workspace", () => {
  const text = flat(skill());
  // `optimize` rounds up to coarse steps, so its memory column is never the value proposed
  assert.match(text, /Do not use the memory value `optimize` prints/);
  assert.match(text, /the larger of 1\.5 times the peak and 1\.5 times the current limit/);
  assert.match(text, /docker ps -a --filter name=\^<feature>-/);
  assert.match(text, /Exit 75/);
  assert.match(text, /No worktree for the service's repo in this workspace: change nothing/);
  assert.match(text, /a failed or interrupted call writes nothing from it/);
  assert.doesNotMatch(text, /--save/);
});

test("the doc section is only the pointer to the skill", () => {
  const doc = read("docs/docker-resource-optimization.md");
  const section = doc.split("\n## Tune feature limits\n")[1].split("\n## ")[0].trim();
  assert.match(section, /^Run `\/werkmeister:tune-limits`/);
  assert.equal(section.split("\n").length, 2);
});
