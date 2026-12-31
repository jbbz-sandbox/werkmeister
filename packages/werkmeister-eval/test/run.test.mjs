// The trial loop with a stub `claude` on a stub-only PATH (testing standard): resume, invalid
// re-runs up to MAX_INVALID, and the stop before a trial that would cross a cap.
// Run: pnpm run build && node --test test/run.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const { cliFence, noWayOut, runCells, promptFor, MAX_INVALID } = await import(
  "../dist/standards-delivery/run.js"
);
const config = await import("werkmeister-core/config");
const { loadIngress } = await import("werkmeister-core/global_config");
const { caseFor, loadCases } = await import("../dist/standards-delivery/tasks.js");
const { dbPath, load } = await import("../dist/standards-delivery/db.js");

const CASES = loadCases(fileURLToPath(new URL("fixtures/standards", import.meta.url)));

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
    `#!/bin/sh\necho call >> "${dir}/calls"\necho "$*" >> "${dir}/args"\nwerkmeister status 2>> "${dir}/fence"; echo "exit $?" >> "${dir}/fence"\necho "$WERKMEISTER_CONFIG_FILE $WERKMEISTER_HOST $DOCKER_HOST" >> "${dir}/env"\n/bin/cat "${dir}/stream.jsonl"\n`,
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
      harness: "claude",
      models: ["m"],
      arms: ["A"],
      cases: CASES,
      tasks: [
        [1, "conflict"],
        [2, "conflict"],
      ],
      active: ["service", "observability", "data"],
      n: 2,
      phase: "grid",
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

test("the CLI a login shell finds sees none of this machine's paths, whatever the profile exports", () => {
  const real = {
    WERKMEISTER_WORKSPACES_ROOT: "/real/features",
    WERKMEISTER_REPOS_ROOT: "/real/repos",
    WERKMEISTER_SERVICES_YAML: "/real/services.yaml",
    WERKMEISTER_PORTS_YAML: "/real/ports.yaml",
    WERKMEISTER_MODEL_PRICING_YAML: "/real/model-pricing.yaml",
    WERKMEISTER_CERTS_DIR: "/real/certs",
  };
  const before = { ...process.env };
  try {
    Object.assign(process.env, noWayOut(), real);
    const paths = [
      config.workspacesRoot(),
      config.getReposRoot(),
      config.servicesYamlPath(),
      config.portsYamlPath(),
      config.modelPricingYamlPath(),
      config.sandboxHome(),
      loadIngress().certs_dir,
    ];
    for (const p of paths) assert.ok(p.startsWith(path.join(cliFence(), "home")), p);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k];
    Object.assign(process.env, before);
  }
});

test("a second run resumes: full cells make no calls", async () => {
  const s = setup(0.01);
  assert.equal(await run(s), null);
  assert.equal(s.calls(), 4);
  // what a trial agent starts finds the refusing stub first, never a real `werkmeister`
  assert.match(
    fs.readFileSync(path.join(s.dir, "fence"), "utf8"),
    /^werkmeister is not available in a standards-delivery trial\nexit 1\n/,
  );
  // a login shell can find the real one again: it gets no home, daemon or docker of this machine's
  assert.match(
    fs.readFileSync(path.join(s.dir, "env"), "utf8"),
    /^\S+w9r-sd-fence-\w+\/home\/config\.yaml http:\/\/127\.0\.0\.1:65535 tcp:\/\/127\.0\.0\.1:65535\n/,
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

test("a prompt is the case's own wording, after the arm's prefix", () => {
  const c = caseFor(CASES, 1, "plain");
  assert.equal(promptFor("A", c, "conflict"), c.task.conflict);
  assert.equal(
    promptFor("J", c, "plain"),
    `Work the implement stage (\`stages/03_implement/CONTEXT.md\`), then complete this task: ${c.task.plain}`,
  );
});

test("a task the agent CLI could read as an option or a subcommand never becomes a prompt", () => {
  const c = caseFor(CASES, 1, "plain");
  for (const plain of ["--settings={} Add x", "- Add x", " -c x", "update", ""])
    assert.throws(
      () => promptFor("A", { ...c, task: { plain } }, "plain"),
      /paginated-list/,
      plain,
    );
});

test("a plain run gives the agent the plain wording and records its kind", async () => {
  const s = setup(0);
  assert.equal(await run(s, { tasks: [[2, "plain"]], n: 1 }), null);
  const args = fs.readFileSync(path.join(s.dir, "args"), "utf8");
  const { plain } = caseFor(CASES, 2, "plain").task;
  assert.ok(args.includes(plain));
  assert.ok(!args.includes("Keep it simple"));
  const [r] = load(dbPath("t", s.dir));
  assert.deepEqual([r.kind, r.prompt], ["plain", plain]);
});

test("an invalid trial is re-run, and a cell stops the run at MAX_INVALID", async () => {
  const s = setup(0, true);
  assert.match(await run(s), /cell m\|A\|1\|conflict has 3 invalid trials/);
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
