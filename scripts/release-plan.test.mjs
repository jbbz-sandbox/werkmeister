import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { releasePlan } from "./release-plan.mjs";

test("no queued version PR: changesets/action runs as today", () => {
  const plan = releasePlan({ queuedPr: null });
  assert.equal(plan.runChangesets, true);
  assert.deepEqual(plan.notices, []);
});

test("SW-1266: version PR in the merge queue skips the version step, naming the PR", () => {
  const plan = releasePlan({ queuedPr: 1123 });
  assert.equal(plan.runChangesets, false);
  assert.equal(plan.notices.length, 1);
  assert.match(plan.notices[0], /#1123/);
});

// SW-1270: the glue, run as ci.yml's `plan` step runs it, with a fake `gh`.
const script = fileURLToPath(new URL("./release-plan.mjs", import.meta.url));
const ci = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");

/** Runs the script with a `gh` that logs its argv, then runs the shell `ghBody`. */
function runPlan(ghBody) {
  // Stub-only PATH, so the script can't reach a real gh; node is there for the fake's logger.
  const bin = mkdtempSync(join(tmpdir(), "release-plan-"));
  symlinkSync(process.execPath, join(bin, "node"));
  const log = `node -e 'require("fs").appendFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)) + "\\n")' "${bin}/gh.log" "$@"`;
  writeFileSync(join(bin, "gh"), `#!/bin/sh\n${log}\n${ghBody}\n`, { mode: 0o755 });
  const output = join(bin, "output");
  writeFileSync(output, "");
  const r = spawnSync(process.execPath, [script], {
    cwd: bin,
    encoding: "utf8",
    timeout: 30_000,
    env: { PATH: bin, GITHUB_OUTPUT: output, OWNER: "o", NAME: "r" },
  });
  const lines = (f) => readFileSync(f, "utf8").split("\n").filter(Boolean);
  return {
    status: r.status,
    stdout: r.stdout,
    outputs: Object.fromEntries(lines(output).map((l) => l.split("="))),
    ghCalls: lines(join(bin, "gh.log")).map((l) => JSON.parse(l)),
  };
}

test("SW-1270: queued #1123 → run_changesets=false, a notice, and the query asks for isInMergeQueue", () => {
  const r = runPlan("printf '1123\\n'");
  assert.equal(r.status, 0);
  assert.deepEqual(r.outputs, { run_changesets: "false" });
  assert.match(r.stdout, /::notice::Version PR #1123 is in the merge queue/);
  assert.equal(r.ghCalls.length, 1);
  const call = r.ghCalls[0];
  assert.deepEqual(call.slice(0, 2), ["api", "graphql"]);
  for (const f of ["o=o", "r=r", "b=changeset-release/main"]) assert.ok(call.includes(f), f);
  assert.match(
    call.find((a) => a.startsWith("query=")),
    /pullRequests\(headRefName:\$b,states:OPEN[^)]*\)\{nodes\{number isInMergeQueue\}/,
  );
  assert.match(
    call[call.indexOf("--jq") + 1],
    /\.nodes\[\] \| select\(\.isInMergeQueue\) \| \.number$/,
  );
});

test("SW-1270: empty gh answer → run_changesets=true, no notice or warning", () => {
  const r = runPlan("");
  assert.equal(r.status, 0);
  assert.deepEqual(r.outputs, { run_changesets: "true" });
  assert.doesNotMatch(r.stdout, /::(notice|warning)::/);
});

test("SW-1270: gh fails → run_changesets=true and a warning with gh's error", () => {
  const r = runPlan("echo 'HTTP 401: Bad credentials' >&2; exit 1");
  assert.equal(r.status, 0);
  assert.deepEqual(r.outputs, { run_changesets: "true" });
  assert.match(r.stdout, /::warning::release-plan: merge-queue lookup failed: HTTP 401/);
});

test("SW-1270: ci.yml runs the script as step `plan` and reads its run_changesets", () => {
  const step = ci.match(/\n( +)- id: plan\n((?:\1 {2}.*\n)*)/)?.[2];
  assert.ok(step, "ci.yml has a step with id: plan");
  for (const s of ["OWNER:", "NAME:", "run: node scripts/release-plan.mjs"])
    assert.ok(step.includes(s), s);
  const read = new Set([...ci.matchAll(/steps\.plan\.outputs\.(\w+)/g)].map((m) => m[1]));
  assert.deepEqual(read, new Set(["run_changesets"]));
});
