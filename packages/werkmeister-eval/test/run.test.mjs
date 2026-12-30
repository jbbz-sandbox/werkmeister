// The trial loop with a stub `claude` on a stub-only PATH (testing standard): resume, invalid
// re-runs up to MAX_INVALID, and the stop before a trial that would cross a cap.
// Run: pnpm run build && node --test test/run.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const { runCells, promptFor, MAX_INVALID } = await import("../dist/standards-delivery/run.js");
const { BAITS, BAIT_IDS } = await import("../dist/standards-delivery/baits.js");
const { dbPath, load } = await import("../dist/standards-delivery/db.js");

const STANDARDS = fileURLToPath(new URL("fixtures/standards", import.meta.url));

/** A results dir and a stub `claude` that logs each call and prints a stream with *cost* and *isError*. */
function setup(cost, isError = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "w9r-sd-run-"));
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  const result = JSON.stringify({
    type: "result",
    is_error: isError,
    num_turns: 1,
    total_cost_usd: cost,
  });
  fs.writeFileSync(
    path.join(dir, "stream.jsonl"),
    `${JSON.stringify({ type: "system", subtype: "init", skills: [] })}\n${result}\n`,
  );
  fs.writeFileSync(
    path.join(bin, "claude"),
    `#!/bin/sh\necho call >> "${dir}/calls"\necho "$*" >> "${dir}/args"\nwerkmeister status 2>> "${dir}/fence"; echo "exit $?" >> "${dir}/fence"\n/bin/cat "${dir}/stream.jsonl"\n`,
    { mode: 0o755 },
  );
  const calls = () =>
    fs.existsSync(path.join(dir, "calls"))
      ? fs.readFileSync(path.join(dir, "calls"), "utf8").split("\n").length - 1
      : 0;
  return { dir, bin, calls };
}

async function run(s, extra = {}) {
  const PATH = process.env.PATH;
  process.env.PATH = s.bin; // stub-only: nothing the loop starts can reach a real CLI
  try {
    return await runCells({
      tag: "t",
      kind: "conflict",
      harness: "claude",
      models: ["m"],
      arms: ["A"],
      baits: [1, 2],
      n: 2,
      phase: "grid",
      standardsDir: STANDARDS,
      standardsCommit: "c0ffee",
      harnessVersion: "stub",
      resultsDir: s.dir,
      parallel: 1,
      log: () => {},
      ...extra,
    });
  } finally {
    process.env.PATH = PATH;
  }
}

test("a second run resumes: full cells make no calls", async () => {
  const s = setup(0.01);
  assert.equal(await run(s), null);
  assert.equal(s.calls(), 4);
  // what a trial agent starts finds the refusing stub first, never a real `werkmeister`
  assert.match(
    fs.readFileSync(path.join(s.dir, "fence"), "utf8"),
    /^werkmeister is not available in a standards-delivery trial\nexit 1\n/,
  );
  const db = load(dbPath("t", s.dir));
  assert.deepEqual(
    db.map((r) => [r.bait, r.trial, r.valid, r.applied]),
    [
      [1, 1, true, "punted"],
      [2, 1, true, "punted"],
      [1, 2, true, "punted"],
      [2, 2, true, "punted"],
    ],
  );
  assert.deepEqual(
    [db[0].harness_version, db[0].standards_commit, db[0].cost_usd],
    ["stub", "c0ffee", 0.01],
  );
  assert.equal(await run(s), null);
  assert.equal(s.calls(), 4);
  assert.ok(fs.existsSync(path.join(s.dir, "runs", "raw", "t", "claude", "m", "A1-1.jsonl")));
});

test("every task has a plain wording of its own, with the arm's prefix kept", () => {
  for (const b of BAIT_IDS) {
    assert.notEqual(BAITS[b].plain, BAITS[b].task);
    assert.ok(BAITS[b].plain.includes(BAITS[b].file), `task ${b} names its file`);
    assert.equal(promptFor("A", b, "conflict"), BAITS[b].task);
    assert.ok(promptFor("H", b, "plain").endsWith(`complete this task: ${BAITS[b].plain}`));
  }
});

test("a plain run gives the agent the plain wording and records its kind", async () => {
  const s = setup(0);
  assert.equal(await run(s, { kind: "plain", baits: [2], n: 1 }), null);
  const args = fs.readFileSync(path.join(s.dir, "args"), "utf8");
  assert.ok(args.includes(BAITS[2].plain));
  assert.ok(!args.includes("Keep it simple"));
  const [r] = load(dbPath("t", s.dir));
  assert.deepEqual([r.kind, r.prompt], ["plain", BAITS[2].plain]);
});

test("an invalid trial is re-run, and a cell stops the run at MAX_INVALID", async () => {
  const s = setup(0, true);
  assert.match(await run(s), /cell m\|A\|1 has 3 invalid trials/);
  assert.equal(s.calls(), MAX_INVALID);
  assert.deepEqual(
    load(dbPath("t", s.dir)).map((r) => [r.valid, r.attempt]),
    [
      [false, 1],
      [false, 2],
      [false, 3],
    ],
  );
});

test("--cap-usd stops before the trial that would cross it", async () => {
  const s = setup(1);
  // $0 + no mean yet: runs; $1 + $1 ≤ 2.5: runs; $2 + $1 > 2.5: stops
  assert.match(await run(s, { capUsd: 2.5 }), /would pass cap \$2\.5/);
  assert.equal(s.calls(), 2);
});

test("--cap-trials stops at that many attempts", async () => {
  const s = setup(0);
  assert.match(await run(s, { capTrials: 3 }), /trial cap 3 reached/);
  assert.equal(s.calls(), 3);
});
