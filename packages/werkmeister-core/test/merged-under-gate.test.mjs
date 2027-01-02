// SW-1795: a PR status check that found the PR merged stopped the containers under a running gate, and the gate then
// said to rerun `pr open`, or that there was no capacity.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import { test } from "node:test";

import { writeLastStop } from "../dist/agent_state.js";
import { gateRunningMarker } from "../dist/lifecycle.js";
import { formatGate, readPrFiles, refreshPrStatus, writePrFields } from "../dist/pr_lifecycle.js";
import { pinWerkmeisterRoot } from "./fixtures.mjs";
import {
  API_EXEC,
  answer,
  bare,
  clean,
  DIFF_API,
  deps,
  gate,
  icmWorkspace,
  prFile,
  testRow,
} from "./gate-helpers.mjs";

pinWerkmeisterRoot();

const URL9 = "https://github.com/o/app/pull/9";
const MERGED = JSON.stringify({ state: "MERGED", mergeCommit: { oid: "abc123" }, number: 9 });

/** A status check that finds the PR merged, with the gate's marker last beaten *age* ms ago (none: no gate). */
async function mergedWith(age) {
  const ws = icmWorkspace({ files: { app: prFile({ status: "open", extra: `url: ${URL9}\n` }) } });
  try {
    if (age !== undefined) {
      fs.writeFileSync(gateRunningMarker(ws), "");
      const at = (Date.now() - age) / 1000;
      fs.utimesSync(gateRunningMarker(ws), at, at);
    }
    const d = deps([[/^gh pr view/, { stdout: MERGED }]]);
    const { lines } = await refreshPrStatus(ws, d);
    assert.match(lines.join("\n"), /app: merged/);
    assert.equal(/left up: a gate is running/.test(lines.join("\n")), d.stopped.length === 0);
    return d.stopped.length;
  } finally {
    clean(ws);
  }
}

test("a merge stops no container while a gate runs in the workspace (SW-1795)", async () => {
  assert.equal(await mergedWith(0), 0);
});

test("a merge still stops them with no gate, or with a killed gate's old marker (SW-1795)", async () => {
  assert.equal(await mergedWith(undefined), 1);
  assert.equal(await mergedWith(10 * 60_000), 1);
});

/** A gate whose container stops in its row just after the PR reads *status*, with werkmeister's stop record or none. */
async function stoppedIn(status, recorded) {
  const ws = icmWorkspace();
  try {
    const d = answer(
      deps([
        DIFF_API,
        [/^docker inspect -f \{\{\.State\.Status\}\}/, { stdout: "exited 2026-12-26T00:00:00Z\n" }],
        [/^docker inspect .*State\.Paused/, { stdout: "false 2026-12-26T00:00:00Z\n" }],
      ]),
      API_EXEC,
      [{ code: 1, stderr: "container is not running\n" }],
    );
    const run = d.run;
    d.run = async (bin, args, ...rest) => {
      if (API_EXEC.test([bin, ...bare(args)].join(" "))) {
        // What another process's status check does on a merge.
        writePrFields(readPrFiles(ws)[0], { status, url: URL9 });
        if (recorded)
          writeLastStop(ws, {
            at: new Date().toISOString(),
            why: "a PR status check that found the PR merged or shipped",
            killed: [],
          });
      }
      return run(bin, args, ...rest);
    };
    const g = await gate(ws, d);
    return { row: testRow(g).detail, text: formatGate("app", g).join("\n"), retry: g.retry };
  } finally {
    clean(ws);
  }
}

test("a gate whose PR merged under it says so, not to rerun or that capacity ran out (SW-1795)", async () => {
  for (const status of ["merged", "shipped"]) {
    const { row, text, retry } = await stoppedIn(status, true);
    assert.match(row, /the PR has merged/i);
    assert.doesNotMatch(text, /rerun `werkmeister pr open`|no capacity|retry later/);
    assert.notEqual(retry, true);
  }
});

test("a container that something else stopped is not put down to the merge (SW-1795)", async () => {
  const { row, retry } = await stoppedIn("merged", false);
  assert.match(row, /werkmeister recorded no stop/);
  assert.doesNotMatch(row, /the PR has merged/i);
  assert.equal(retry, true);
});
