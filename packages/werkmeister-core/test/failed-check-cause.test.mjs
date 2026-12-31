// SW-1746: a check that failed while its run was still going woke the session with only a link, and for `coverage` the
// excerpt was passing tests with "fail" or "error" in their names.

import assert from "node:assert/strict";
import * as path from "node:path";
import { test } from "node:test";
import { claimCallbacks, failureExcerpt } from "../dist/pr_lifecycle.js";
import { pinWerkmeisterRoot } from "./fixtures.mjs";
import { clean, deps, icmWorkspace, prFile } from "./gate-helpers.mjs";

pinWerkmeisterRoot();

const URL9 = "https://github.com/o/app/pull/9";
const LINK = "https://github.com/o/app/actions/runs/5/job/1";
const T = "2026-12-31T10:00:00.1234567Z ";
const PASSING = [
  "werkmeister-core:test:coverage: # Subtest: a gate that fails says so",
  "werkmeister-core:test:coverage: ok 12 - a gate that fails says so",
  "werkmeister:test:coverage:  ✓ src/errors.test.ts > an error is shown 12ms",
  "werkmeister:test:coverage: \u001b[32m✓\u001b[39m src/fail.test.ts (3 tests) 9ms",
  "werkmeister-core:test:coverage: ✔ reports a failed push (1.2ms)",
  "werkmeister-core:test:coverage: # fail 0",
];
const FAILED =
  "werkmeister-core:test:coverage: not ok 13 - pr rebase --autosquash regenerates each commit";
const ERROR = "werkmeister-core:test:coverage:   error: 'Expected values to be strictly equal'";
/** A job's own log, as `gh api …/jobs/<id>/logs` gives it: a time, then the text, no job or step. */
const RAW = [...PASSING, FAILED, ERROR].map((l) => `${T}${l}`).join("\r\n");

async function wake(table) {
  const ws = icmWorkspace({
    files: {
      app: prFile({
        status: "open",
        extra: `url: ${URL9}\nsession: s-1\nnotified_review: "2026-12-31T09:00:00Z"\n`,
      }),
    },
  });
  try {
    const view = {
      ...{ state: "OPEN", number: 9, headRefOid: "1111111", baseRefName: "main" },
      ...{ mergeable: "MERGEABLE", reviews: [], comments: [] },
      statusCheckRollup: [
        { __typename: "CheckRun", name: "coverage", conclusion: "FAILURE", detailsUrl: LINK },
      ],
    };
    const d = deps([[/^gh pr view/, { stdout: JSON.stringify(view) }], ...table]);
    const r = await claimCallbacks([ws], { desktop: false }, d, path.join(ws, "watch.lock"));
    assert.equal(r.claimed.length, 1);
    return { message: r.claimed[0].message, calls: d.calls };
  } finally {
    clean(ws);
  }
}
const STILL_GOING = [
  /^gh run view --job 1 --log-failed/,
  { code: 1, stderr: "run 5 is still in progress; logs will be available when it is complete" },
];

test("a check that fails while its run is still going wakes with the failure from its job's log (SW-1746)", async () => {
  const { message } = await wake([
    STILL_GOING,
    [/^gh api repos\/o\/app\/actions\/jobs\/1\/logs$/, { stdout: RAW }],
  ]);
  assert.match(message, /check coverage failed .*\n {2}Cause:\n {4}.*not ok 13 - pr rebase/);
  assert.match(message, /Expected values to be strictly equal/);
  assert.doesNotMatch(message, /says so|errors\.test|fail\.test|failed push|# fail 0|\r/);
});

test("with no log to read either way, the wake keeps the link (SW-1746)", async () => {
  const { message } = await wake([
    STILL_GOING,
    [/^gh api repos\/o\/app\/actions\/jobs\/1\/logs$/, { code: 1, stderr: "HTTP 404" }],
  ]);
  assert.ok(message.includes(`see ${LINK}`), message);
});

test("a finished run's log is read once, as before (SW-1746)", async () => {
  const { calls } = await wake([
    [/^gh run view --job 1 --log-failed/, { stdout: `coverage\tRun\t${T}${ERROR}` }],
  ]);
  assert.ok(!calls.some((c) => c.includes("/actions/jobs/")), calls.join("\n"));
});

test("failureExcerpt leaves out passing tests, and names a failed test above 20 other error lines (SW-1746)", () => {
  assert.equal(failureExcerpt(RAW), `${FAILED}\n${ERROR}`);
  const noise = Array.from({ length: 30 }, (_, i) => `${T}error line ${i}`);
  const [first, ...rest] = failureExcerpt([...noise, `${T}${FAILED}`].join("\n")).split("\n");
  assert.equal(first, FAILED);
  assert.equal(rest.length, 19);
  assert.equal(failureExcerpt(`${T}error: a\tb\tc`), "error: a\tb\tc", "tabs in a raw line stay");
});

test("in a whole job's log with no failed test, the excerpt starts in the step that failed (SW-1746)", () => {
  const step = (cmd, ...out) => [
    `##[group]Run ${cmd}`,
    cmd,
    "shell: bash -eo pipefail {0}",
    "##[endgroup]",
    ...out,
  ];
  const log = [
    ...step("docker pull", ...Array.from({ length: 30 }, (_, i) => `GraduationError-${i}.html`)),
    ...step(
      "./check.sh # fail on a drop",
      "﹣ a chown that fails says so (0.1ms) # SKIP",
      "coverage failed: 80 < 90",
    ),
    "##[error]Process completed with exit code 1.",
    ...step("cleanup", "error: nothing to clean"),
  ];
  assert.match(
    failureExcerpt(log.map((l) => `${T}${l}`).join("\n")),
    /^coverage failed: 80 < 90\nerror: Process completed with exit code 1\.\n/,
  );
});

const EXIT = "##[error]Process completed with exit code 1.";
for (const [what, log, cause] of [
  [
    "an annotation shaped like a failed test",
    ["##[group]Run ./check.sh", "##[endgroup]", "##[error]✖ schema.json does not match", EXIT],
    "error: ✖ schema.json does not match",
  ],
  [
    "a failed test whose name says warning",
    ["not ok 3 - prints a warning", EXIT],
    "not ok 3 - prints a warning",
  ],
  [
    "a cause above a group the failed step printed itself",
    [
      ...["##[group]Run ./all.sh", "##[endgroup]", "error TS2322: bad type"],
      ...["##[group]Run docs", "##[endgroup]", EXIT],
    ],
    "error TS2322: bad type",
  ],
  [
    "a cause in an earlier step that hid its failure",
    [
      ...["##[group]Run build || echo bad=1", "##[endgroup]", "error TS2322: bad type"],
      ...['##[group]Run test -z "$bad"', "##[endgroup]", EXIT],
    ],
    "error TS2322: bad type",
  ],
  [
    "a cause above a failed step that says only that something failed",
    [
      ...["##[group]Run build || echo bad=1", "##[endgroup]", "error TS2322: bad type"],
      ...["##[group]Run gate", "##[endgroup]", "##[error]Some checks failed", EXIT],
    ],
    "error TS2322: bad type",
  ],
])
  test(`the excerpt keeps ${what} (SW-1746)`, () => {
    const lines = failureExcerpt(log.map((l) => `${T}${l}`).join("\n")).split("\n");
    assert.ok(lines.includes(cause), lines.join("\n"));
  });
