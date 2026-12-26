// SW-1540: an `Alternative:` line is an option nobody chose, so it promises no follow-up.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { clean, DIFF_API, deps, gate, icmWorkspace } from "./gate-helpers.mjs";

async function followUps(answer) {
  const ws = icmWorkspace();
  try {
    fs.writeFileSync(
      path.join(ws, "stages", "01_research", "output", "decisions.md"),
      `# d\n\n## Q4. Gate on Grok\nstatus: decided\n\n${answer}\n`,
    );
    const g = await gate(ws, deps([DIFF_API]));
    return g.checks.find((c) => c.name === "follow-ups");
  } finally {
    clean(ws);
  }
}

test("gate: a decided question's unchosen Alternative line promises no follow-up (SW-1540)", async () => {
  for (const alternative of [
    // sw-1533's Q4, as written.
    "Alternative: if Q5's payload check in stage 3 shows the gate can't read Grok's edits, ship the gate as missing (`hooks: partial on cursor (standards gate)`) and file a follow-up.",
    "Alternatives: file a follow-up.",
    "**Alternative:** file a follow-up.",
    "- Alternative: file a follow-up.",
    "Alternatives:\n- file a follow-up\n- do nothing",
    "Alternative: ship it as missing\nand file a follow-up.",
  ]) {
    const row = await followUps(`Ship the gate now.\n\n${alternative}`);
    assert.equal(row.ok, true, `${alternative}\n${row.detail}`);
  }
});

test("gate: an answer that picks the alternative, or promises one itself, still needs the issue key (SW-1540)", async () => {
  for (const answer of [
    "**Decided:** the alternative.\n\nAlternative: ship it as missing and file a follow-up.",
    "**Decided:** the alternative.\n\nAlternatives:\n- file a follow-up",
    "**Decided:** option B.\n\nOptions:\n- Alternative: do nothing.\n- B: file a follow-up.",
    "Ship it and file a follow-up.\n\nAlternative: do nothing.",
    "Alternative: do nothing.\n\nShip it and file a follow-up.",
    "Alternative: do nothing.\n**Decided:** ship it and file a follow-up.",
    "Alternative: do nothing.\n**Decided (approved in chat 2026-12-26):** ship it and file a follow-up.",
    "- Alternative: do nothing.\n- **Decided**: ship it and file a follow-up.\n- status: decided",
  ]) {
    const row = await followUps(answer);
    assert.equal(row.ok, false, answer);
    assert.match(row.detail, /no issue key: 01_research: ## Q4\. Gate on Grok/);
  }
});
