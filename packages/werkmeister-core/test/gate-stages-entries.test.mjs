// SW-1347: the stages row looks only at stage folders, not a Finder `stages/.DS_Store` or other loose entries.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { clean, DIFF_API, deps, gate, icmWorkspace } from "./gate-helpers.mjs";

const stagesRow = (g) => g.checks.find((c) => c.name === "stages");

for (const [label, make] of [
  ["a .DS_Store file", (s) => fs.writeFileSync(path.join(s, ".DS_Store"), "")],
  ["a dot-folder", (s) => fs.mkdirSync(path.join(s, ".hidden"))],
  ["a loose file", (s) => fs.writeFileSync(path.join(s, "00_notes.md"), "x")],
]) {
  test(`runGate: ${label} under stages/ is not a stage with no output (SW-1347)`, async () => {
    const ws = icmWorkspace();
    try {
      make(path.join(ws, "stages"));
      const row = stagesRow(await gate(ws, deps([DIFF_API])));
      assert.equal(row.detail, "every earlier stage has output");
      assert.equal(row.ok, true);
    } finally {
      clean(ws);
    }
  });
}

test("runGate: an earlier stage folder with no output still fails beside a .DS_Store (SW-1347)", async () => {
  const ws = icmWorkspace({ researchDone: false });
  try {
    fs.writeFileSync(path.join(ws, "stages", ".DS_Store"), "");
    const row = stagesRow(await gate(ws, deps([DIFF_API])));
    assert.equal(row.detail, "no output yet: 01_research");
    assert.equal(row.ok, false);
  } finally {
    clean(ws);
  }
});
