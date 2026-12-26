// SW-1550: ICM decisions files head the list `Other options:`; its unchosen lines promise nothing.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { clean, DIFF_API, deps, gate, icmWorkspace } from "./gate-helpers.mjs";

async function followUps(answer, heading) {
  const ws = icmWorkspace();
  try {
    fs.writeFileSync(
      path.join(ws, "stages", "01_research", "output", "decisions.md"),
      `# d\n\n## D2. Root workspace\nstatus: decided\n\n${answer}\n\n${heading}\n- A — no ticket.\n- B — file a follow-up to rework and ship it.\n`,
    );
    const g = await gate(ws, deps([DIFF_API]));
    return g.checks.find((c) => c.name === "follow-ups");
  } finally {
    clean(ws);
  }
}

test("gate: an unchosen option under a line ending in `options:` promises no follow-up (SW-1550)", async () => {
  for (const heading of [
    "Options:",
    "Other options:",
    "**Other options:**",
    "**Other options**:",
    "The other options:",
  ]) {
    const row = await followUps("**Decided (option A):** no ticket.", heading);
    assert.equal(row.ok, true, `${heading}\n${row.detail}`);
    const picked = await followUps("**Decided:** option B.", heading);
    assert.equal(picked.ok, false, heading);
  }
});

test("gate: a sentence that only mentions options starts no list (SW-1550)", async () => {
  for (const [answer, heading] of [
    ["We dropped the other options and file a follow-up.", "Notes:"],
    ["Ship it.", "We looked at other options\nand will file a follow-up."],
    ["Ship it.", "We file a follow-up to weigh the options:"],
  ])
    assert.equal((await followUps(answer, heading)).ok, false, heading);
});
