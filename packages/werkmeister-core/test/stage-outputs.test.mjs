// SW-1508: stageOutputs lists what each ICM stage wrote, for the VS Code card's links,
// and marks the gates proposedGates finds as waiting on the person.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { stageOutputs } from "../dist/sandbox.js";

function workspace(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stage-outputs-"));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    if (text !== null) fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

const PR_DRAFT = "---\nrepo: o/werkmeister\nbranch: me/ws\nstatus: draft\n---\n# feat: x\n";

test("no stages/ folder: nothing", async () => {
  assert.deepEqual(await stageOutputs(workspace({})), []);
});

test("empty outputs, a .gitkeep, a log or a subfolder: nothing", async () => {
  const dir = workspace({
    "stages/01_research/output/.gitkeep": "",
    "stages/03_implement/output/gate-run.log": "exit 0",
    "stages/02_spec/output/drafts/old.md": "x",
    "stages/03_implement/CONTEXT.md": "no output/ yet",
  });
  assert.deepEqual(await stageOutputs(dir), []);
});

test("several stages: stage order then name order, gates marked", async () => {
  const dir = workspace({
    "stages/02_spec/output/spec.md": "status: decided\n",
    "stages/01_research/output/inventory.md": "# inventory\n",
    "stages/01_research/output/decisions.md": "## 1\nstatus: proposed\n",
    "stages/04_propose/output/pr-werkmeister.md": PR_DRAFT,
    "stages/notes/output/stray.md": "not a stage folder",
  });
  assert.deepEqual(await stageOutputs(dir), [
    { stage: "01_research", file: "decisions.md", proposed: true },
    { stage: "01_research", file: "inventory.md", proposed: false },
    { stage: "02_spec", file: "spec.md", proposed: false },
    { stage: "04_propose", file: "pr-werkmeister.md", proposed: true },
  ]);
});
