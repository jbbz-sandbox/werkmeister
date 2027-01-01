// SW-1744: CI's coverage job fails a PR whose package lost more than 1 point against main; the gate that passed the same
// commit said nothing. It now warns after the test rows, and never fails for it. git, gh and docker are stubs.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { API_EXEC, bare, clean, deps, gate, icmWorkspace, REGISTRY } from "./gate-helpers.mjs";

const BASE = "b".repeat(40);
const OLDER = "a".repeat(40);
const NEWER = "c".repeat(40); // on main, but not in the tested branch
const LISTED = [
  { id: 9, head_sha: NEWER },
  { id: 7, head_sha: OLDER },
];
const RUNS_CALL = /^gh api .*\/runs\?/;
const pcts = (lines) => ({ lines, branches: 80, functions: 80, statements: 80 });

const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
};

/** What the api service's `test:coverage` leaves behind. */
function writeReport(ws, lines) {
  const dir = path.join(ws, "app", "apps", "api");
  const total = Object.fromEntries(
    Object.entries(pcts(lines)).map(([m, pct]) => [m, { total: 100, covered: pct, pct }]),
  );
  writeJson(path.join(dir, "package.json"), { name: "demo-api" });
  writeJson(path.join(dir, "coverage", "coverage-summary.json"), { total });
}

/** The gate on a repo whose api test row measures *now* lines %, where the run GitHub holds measured *was*. */
async function coverageRows({
  now = 92.31,
  was = 94.67,
  github = { stdout: JSON.stringify({ workflow_runs: LISTED }) },
  check = { workflow: "ci.yml", max_drop: 1 },
  testCode = 0,
  download = 0, // gh run download's exit code
  written = null, // the report's mtime, when not now
} = {}) {
  const ws = icmWorkspace();
  try {
    const d = deps(
      [
        [/diff --name-only origin\/main\.\.\.HEAD/, { stdout: "apps/api/x.ts\n" }],
        [/merge-base origin\/main HEAD$/, { stdout: `${BASE}\n` }],
        [/rev-list .*b{40}$/, { stdout: `${BASE}\n${OLDER}\n` }],
        [RUNS_CALL, github],
        [API_EXEC, { code: testCode, stdout: "ran" }],
      ],
      { repos: { app: { ...REGISTRY.repos.app, ...(check && { coverage_check: check }) } } },
    );
    const { run } = d;
    const downloaded = [];
    const limits = [];
    d.run = async (bin, args, ...rest) => {
      if (API_EXEC.test([bin, ...bare(args)].join(" "))) {
        writeReport(ws, now);
        const file = path.join(ws, "app/apps/api/coverage/coverage-summary.json");
        if (written) fs.utimesSync(file, written, written);
      }
      if (bin === "gh" && /\/runs\?|^run download/.test(args.join(" "))) limits.push(rest[2]);
      if (bin === "gh" && args[0] === "run" && args[1] === "download") {
        downloaded.push(args[2]);
        if (download) return { code: download, stdout: "", stderr: "artifact expired" };
        writeJson(path.join(args[args.indexOf("-D") + 1], "summary.json"), {
          commit: OLDER,
          packages: { "demo-api": pcts(was) },
        });
      }
      return run(bin, args, ...rest);
    };
    const g = await gate(ws, d);
    const rows = g.checks.filter((c) => c.name === "coverage");
    return { g, rows, downloaded, limits, calls: d.calls };
  } finally {
    clean(ws);
  }
}

test("a drop over the limit warns with the package and the drop, and the gate still passes (SW-1744)", async () => {
  const { g, rows, downloaded } = await coverageRows();
  assert.equal(rows.length, 1, JSON.stringify(g.checks));
  assert.equal(rows[0].ok, true);
  assert.match(rows[0].detail, /^warning: demo-api lines 92\.31 % \(was 94\.67 %, -2\.36 points/);
  assert.match(rows[0].detail, /limit 1\b/);
  assert.equal(g.ok, true, JSON.stringify(g.checks.filter((c) => !c.ok)));
  assert.deepEqual(
    downloaded,
    ["7"],
    "the nearest run of a commit the branch holds, not main's newest",
  );
});

test("a drop of exactly the limit prints no drop warning (SW-1744)", async () => {
  const { g, rows } = await coverageRows({ now: 93.67 });
  assert.equal(rows.length, 1, "the comparison ran");
  assert.doesNotMatch(rows[0].detail, /warning|demo-api/);
  assert.equal(g.ok, true);
});

test("a package the baseline has no lines % for is no drop (SW-1744)", async () => {
  const { rows, downloaded } = await coverageRows({ was: null });
  assert.deepEqual(downloaded, ["7"]);
  assert.equal(rows.length, 1);
  assert.doesNotMatch(rows[0].detail, /warning|no baseline/);
});

for (const [why, github] of Object.entries({
  "no run of a commit the branch holds": {
    stdout: JSON.stringify({ workflow_runs: [{ id: 9, head_sha: NEWER }] }),
  },
  "GitHub can't be asked": { code: 1, stderr: "gh: HTTP 503" },
  "GitHub answers something else": { stdout: "not json" },
}))
  test(`with no baseline the gate says so and goes on: ${why} (SW-1744)`, async () => {
    const { g, rows, downloaded } = await coverageRows({ github });
    assert.equal(rows.length, 1, JSON.stringify(g.checks));
    assert.equal(rows[0].ok, true);
    assert.match(rows[0].detail, /no baseline/);
    assert.equal(g.ok, true);
    assert.deepEqual(downloaded, []);
  });

test("a baseline that can't be downloaded is no baseline, and neither GitHub call waits over a minute (SW-1744)", async () => {
  const { g, rows, limits } = await coverageRows({ download: 1 });
  assert.match(rows[0].detail, /no baseline: artifact expired/);
  assert.equal(g.ok, true);
  assert.deepEqual(limits, [60_000, 60_000]);
});

test("a report older than this gate is not compared (SW-1744)", async () => {
  const { rows, calls } = await coverageRows({ written: new Date(Date.now() - 3_600_000) });
  assert.deepEqual(rows, []);
  assert.ok(
    calls.some((c) => API_EXEC.test(c)),
    "the test row ran",
  );
});

test("a repo that sets no coverage_check is not compared, and GitHub is not asked (SW-1744)", async () => {
  const { g, rows, calls } = await coverageRows({ check: null });
  assert.deepEqual(rows, []);
  assert.ok(
    calls.some((c) => API_EXEC.test(c)),
    "the test row ran",
  );
  assert.ok(!calls.some((c) => RUNS_CALL.test(c)));
  assert.equal(g.ok, true);
});

test("a failed test row's partial report is not compared (SW-1744)", async () => {
  const { g, rows } = await coverageRows({ testCode: 1 });
  assert.ok(g.checks.some((c) => c.name === "test api" && !c.ok));
  assert.deepEqual(rows, []);
});
