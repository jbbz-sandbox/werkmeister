// SW-1577: the two-machine rules live in the skills, so no root CLAUDE.md has to hold them.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

const skill = (name) =>
  fs.readFileSync(
    path.resolve(import.meta.dirname, `../../../plugins/werkmeister/skills/${name}/SKILL.md`),
    "utf8",
  );
const between = (text, from, to) => {
  assert.ok(text.includes(from) && text.includes(to), `${from} … ${to}`);
  return text.slice(text.indexOf(from), text.indexOf(to));
};

test("next-wave: one commit, one release, and check-in per machine, only with the setting", () => {
  const step0 = between(skill("next-wave"), "**A wave on several machines", "## 1. Read");
  assert.match(step0, /only when `next_wave\.machine` is set/);
  assert.match(step0, /builds the CLI from the same `main` commit/);
  assert.match(step0, /one release, once every PR from every machine has merged/);
  assert.match(step0, /Run `\/check-in` on each machine/);
});

test("SW-1588: step 0 asks once for every ticket filing left, and never marks triage done", () => {
  const step = between(
    skill("next-wave"),
    "**Place what filing left",
    "**A wave on several machines",
  );
  assert.match(step, /report\.py \$ARGS --unplaced/);
  assert.match(step, /Ask \*\*one\*\* question for all of them, never one per ticket/);
  assert.match(step, /Nothing is written before the answer/);
  assert.match(step, /Never pass `--verify` or `--mark` here/);
});

test("next-wave never adds back another machine's work, and asks about unassigned leads, not members", () => {
  const text = skill("next-wave");
  assert.match(between(text, "- Machine labels:", "- Links:"), /Never add it back/);
  const ask = between(text, "### Unassigned leads", "### Assign the wave");
  assert.match(ask, /drop the members of another machine's group/);
  assert.match(ask, /each candidate that leads no group, labelled or not/);
  assert.match(ask, /goes where that lead goes, never a candidate here/);
  assert.match(ask, /ask the person one question that names them all/);
});

test("triage proposes a machine per group and writes only wave-* labels", () => {
  const text = skill("triage");
  const propose = between(text, "Then the **machines**", "Then the **known-issues pass**");
  assert.match(propose, /only with `next_wave\.machines`/);
  assert.match(propose, /the label sits on its lead, never on a member/);
  assert.match(propose, /change the same files go to the same machine/);
  assert.match(text, /machines: the plan's `machines`.*Never `set`/);
  assert.match(text, /machines: `gh issue edit N -R <owner\/repo> --add-label wave-<machine>`/);
});

test("triage writes one wave plan for all machines, and next-wave reads the same file", () => {
  const triage = skill("triage");
  const plan = between(triage, "Then the **wave plan**", "Then the **known-issues pass**");
  assert.match(plan, /run over every machine's candidates together/);
  assert.match(plan, /## Start on <machine>/);
  assert.match(plan, /## Waits/);
  assert.match(triage, /write it to `next-wave-plan\.md` in the workspaces root/);
  const read = between(skill("next-wave"), "- Wave plan:", "- Links:");
  assert.match(read, /read `next-wave-plan\.md` in the workspaces root/);
  assert.match(read, /never start a ticket `issue ready` left out/);
  assert.match(read, /plan from the tracker as below/);
  assert.match(read, /A ticket in neither table was filed later: defer it and name it/);
});

test("building the wave plan assigns nothing, and compares work in flight on every machine", () => {
  const plan = between(skill("triage"), "Then the **wave plan**", "Then the **known-issues pass**");
  assert.match(plan, /Assign nothing and create nothing/);
  assert.doesNotMatch(plan, /steps 2 and 3/);
  assert.match(plan, /every In Progress and In Review ticket in the report too, whichever machine/);
});

test("a used-up wave plan falls back to the tracker, and its Waits rows still hold", () => {
  const read = between(skill("next-wave"), "- Wave plan:", "- Links:");
  assert.match(read, /closed, already in a workspace, or left out by `issue ready`/);
  assert.match(read, /While the file exists its `Waits` rows hold there too/);
});
