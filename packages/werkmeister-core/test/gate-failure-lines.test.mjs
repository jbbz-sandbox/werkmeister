// A gate test row's failure lines by line shape, not by words in passing test names (SW-1329).
import assert from "node:assert/strict";
import { test } from "node:test";

import { failedRowExcerpt } from "../dist/pr_lifecycle.js";
import {
  API_EXEC,
  answer,
  clean,
  DIFF_API,
  deps,
  gate,
  icmWorkspace,
  testRow,
  VITEST_RPC_TIMEOUT,
} from "./gate-helpers.mjs";

const execs = (d) => d.calls.filter((c) => API_EXEC.test(c)).length;

// Passing lines from a real row log (SW-1268's pr open run 5) whose names hold × or FAIL.
const PASSING_FAIL_NAMES = [
  "werkmeister:test:coverage:    ✓ on macOS --json adds the Mac's own load and budget.host_load_mac's default, 4 × cores  940ms",
  "werkmeister-core:test:coverage: # Subtest: gate fails on an unfinished stage, a FAIL row and an unapproved file, before the tests (SW-150)",
  "werkmeister-core:test:coverage: ok 880 - gate fails on an unfinished stage, a FAIL row and an unapproved file, before the tests (SW-150)",
  "werkmeister-core:test:coverage:     ok 3 - a FAIL row fails",
];

test("runGate: passing test names holding × or FAIL beside the RPC timeout are still retried (SW-1329)", async () => {
  const ws = icmWorkspace();
  try {
    const stdout = `${PASSING_FAIL_NAMES.join("\n")}\n${VITEST_RPC_TIMEOUT}`;
    const d = answer(deps([DIFF_API]), API_EXEC, [{ code: 1, stdout }, {}]);
    const g = await gate(ws, d);
    assert.equal(execs(d), 2);
    assert.equal(testRow(g).ok, true, testRow(g).detail);
  } finally {
    clean(ws);
  }
});

test("runGate: a real failure line after turbo's prefix beside the RPC timeout fails with no retry (SW-1329)", async () => {
  for (const extra of [
    "werkmeister:test:coverage:    × src/x.test.ts > y 12ms",
    "werkmeister:test:coverage:  FAIL  src/x.test.ts > y",
    "werkmeister-core:test:   ✖ y throws (1.2ms)",
    "werkmeister:test:coverage:  Test Files  1 failed | 95 passed (96)",
  ]) {
    const ws = icmWorkspace();
    try {
      const stdout = `${VITEST_RPC_TIMEOUT}\n${extra}`;
      const d = answer(deps([DIFF_API]), API_EXEC, [{ code: 1, stdout }, {}]);
      const g = await gate(ws, d);
      assert.equal(execs(d), 1, extra);
      assert.equal(testRow(g).ok, false, extra);
    } finally {
      clean(ws);
    }
  }
});

test("failedRowExcerpt: passing lines whose names hold × or FAIL are left out (SW-1329)", () => {
  const out = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
  out[2] = PASSING_FAIL_NAMES[0];
  out[3] = PASSING_FAIL_NAMES[2];
  out[4] = "werkmeister:test:coverage:    × src/x.test.ts > y 12ms";
  out[5] = "werkmeister:test:coverage:  FAIL  src/x.test.ts > y";
  assert.equal(
    failedRowExcerpt(out.join("\n"), 15),
    [out[4], out[5], ...out.slice(-15)].join("\n"),
  );
});
