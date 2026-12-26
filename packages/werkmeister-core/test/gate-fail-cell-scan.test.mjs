// SW-1512: only a table row outside a fence can hold a result; a FAIL cell quoted in prose is not one.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { clean, DIFF_API, deps, gate, icmWorkspace, PASS_BODY, prFile } from "./gate-helpers.mjs";

const TABLE = "| criterion | result | evidence |\n|---|---|---|\n| logic | PASS | read it |\n";
const rounds = (extra = "") =>
  `status: proposed\n\n## Round 1\n- F1 (gate.ts:3): fixed\n${extra}\n## Round 2\n- F2: left: out of scope\n\n`;

/** The named row of a gate run on *review* as review.md, or on *body* as the PR file's. */
async function row(name, { review = `${rounds()}${TABLE}`, body = PASS_BODY }) {
  const ws = icmWorkspace({ files: { app: prFile({ body }) } });
  try {
    const stage = path.join(ws, "stages", "02_implement");
    fs.writeFileSync(path.join(stage, "CONTEXT.md"), "write review.md\n");
    fs.writeFileSync(path.join(stage, "output", "review.md"), review);
    return (await gate(ws, deps([DIFF_API]))).checks.find((c) => c.name === name);
  } finally {
    clean(ws);
  }
}

test("gate: a per-round review.md with one final table passes; without the table it has no PASS row (SW-1512)", async () => {
  assert.equal((await row("review", {})).ok, true);
  const bare = await row("review", { review: rounds() });
  assert.equal(bare.ok, false);
  assert.match(bare.detail, /has no PASS row/);
});

test("gate: a FAIL cell quoted in a bullet, a code span or a fence fails neither review.md nor the PR file (SW-1512)", async () => {
  for (const quote of [
    "- the scan matched a literal | FAIL | cell: fixed\n",
    "- the scan matched `| x | FAIL |`: fixed\n",
    "```\n| criterion | result |\n|---|---|\n| before the fix | FAIL |\n```\n",
    "| note | what |\n|---|---|\n| quoted | `| FAIL |` |\n\n",
  ]) {
    const review = await row("review", { review: `${rounds(quote)}${TABLE}` });
    assert.equal(review.ok, true, `${quote}${review.detail}`);
    const pr = await row("acceptance", { body: `${quote}\n${PASS_BODY}` });
    assert.equal(pr.ok, true, `${quote}${pr.detail}`);
  }
});

test("gate: a real FAIL row still fails, and a PASS cell quoted in prose is no PASS row (SW-1512)", async () => {
  const real = await row("review", { review: `${rounds()}${TABLE}| safety | FAIL | leaks |\n` });
  assert.match(real.detail, /has a FAIL row under "## Round 2": \| safety \| FAIL \| leaks \|/);
  // A table with no `result` column is read by its cells alone.
  const plain = await row("review", { review: "| a | b |\n|---|---|\n| x | FAIL |\n" });
  assert.match(plain.detail, /has a FAIL row/);
  // Three backticks with more on the line are inline code, not a fence that hides the rows below.
  const inline = await row("review", {
    review: `${rounds()}\`\`\`x\`\`\` is the flag\n\n${TABLE}| safety | FAIL | leaks |\n`,
  });
  assert.match(inline.detail, /has a FAIL row/);
  // Nor one that keeps exercise.md's Baseline section open over the results below it.
  for (const above of [
    "## Baseline\n```x``` is the flag",
    "## Baseline\n````\n```sh\n````",
    "~~~sh\n# baseline run\n~~~",
  ]) {
    const ws = icmWorkspace({
      exercise: `${TABLE}\n${above}\n\n## Results\n${TABLE}| safety | FAIL | leaks |\n`,
    });
    try {
      const { checks } = await gate(ws, deps([DIFF_API]));
      const { detail } = checks.find((c) => c.name === "exercise");
      assert.match(detail, /FAIL row under "## Results"/, above);
    } finally {
      clean(ws);
    }
  }
  // Markdown rows need no outer pipes.
  const bare = (cell) => `criterion | result\n--- | ---\nsafety | ${cell}\n`;
  const last = await row("review", { review: `${rounds()}${TABLE}\n${bare("FAIL")}` });
  assert.match(last.detail, /has a FAIL row under "## Round 2": \| safety \| FAIL \|/);
  const open = await row("review", { review: `${rounds()}${TABLE}\n${bare("PENDING")}` });
  assert.match(open.detail, /has a result `PENDING`/);
  assert.equal((await row("review", { review: bare("PASS") })).ok, true);
  // A heading ends the table, so the prose below it is no row.
  const after = `${TABLE}## Notes\nan old row read | FAIL | before the fix\n`;
  assert.equal((await row("review", { review: after })).ok, true);
  const quoted = await row("review", { review: rounds("- each row reads | PASS | now: fixed\n") });
  assert.match(quoted.detail, /has no PASS row/);
});
