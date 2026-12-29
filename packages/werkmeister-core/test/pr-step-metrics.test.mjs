// SW-1211: a PR's steps from its GitHub timeline, live and rebuilt, and the report's sub-columns.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { sandboxHome } from "../dist/config.js";
import { writeFakes } from "../dist/fixture_fakes.js";
import { rebuildMetrics } from "../dist/metrics_rebuild.js";
import { flowMetrics, metricsReport, readMetricsEvents } from "../dist/metrics_report.js";
import { defaultDeps, openPrs, refreshPrStatus } from "../dist/pr_lifecycle.js";
import { prTimeline } from "../dist/pr_timeline.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const Ajv2020 = createRequire(import.meta.url)("ajv/dist/2020.js").default;
const validate = new Ajv2020({
  formats: { "date-time": (s) => !Number.isNaN(Date.parse(s)), uri: (s) => URL.canParse(s) },
}).compile(
  JSON.parse(
    fs.readFileSync(
      new URL(
        "../../../docs/superpowers/specs/2026-11-15-metrics-events.schema.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ),
);

const PR = "https://github.com/o/app/pull/1";
const VERSION_PR = "https://github.com/o/app/pull/2";
const day = (t) => `2026-01-02T${t}Z`;
/** The fake PR opens at 03:04:05 and merges at 04:05:06: a draft, reviewed, out of the queue once, then merged. */
const NODES = [
  { __typename: "ReadyForReviewEvent", id: "R1", createdAt: day("03:10:00") },
  {
    __typename: "PullRequestReview",
    id: "V1",
    submittedAt: day("03:15:00"),
    state: "COMMENTED",
    author: null,
  },
  {
    __typename: "PullRequestReview",
    id: "V2",
    submittedAt: day("03:20:00"),
    state: "APPROVED",
    author: { login: "octocat" },
  },
  { __typename: "PullRequestReview", id: "V3", submittedAt: null, state: "PENDING" },
  { __typename: "AddedToMergeQueueEvent", id: "Q1", createdAt: day("03:30:00") },
  {
    __typename: "RemovedFromMergeQueueEvent",
    id: "Q2",
    createdAt: day("03:40:00"),
    reason: "failed_checks",
  },
  { __typename: "AddedToMergeQueueEvent", id: "Q3", createdAt: day("03:50:00") },
  {
    __typename: "RemovedFromMergeQueueEvent",
    id: "Q4",
    createdAt: day("04:05:06"),
    reason: "merged",
  },
];
const WANT = [
  ["pr.ready", day("03:10:00.000"), undefined],
  ["pr.review", day("03:15:00.000"), "commented ghost"],
  ["pr.review", day("03:20:00.000"), "approved octocat"],
  ["pr.queue", day("03:30:00.000"), "enqueued"],
  ["pr.queue", day("03:40:00.000"), "dequeued failed"],
  ["pr.queue", day("03:50:00.000"), "enqueued"],
  ["pr.queue", day("04:05:06.000"), "dequeued merged"],
  ["release.queue", day("20:00:00.000"), VERSION_PR],
];
const versionPr = { url: VERSION_PR, queuedAt: day("20:00:00") };

/** The log's step and batch lines as WANT's rows, each checked against the schema. */
const stepLines = () =>
  readMetricsEvents()
    .filter((e) => e.id || e.event === "release.queue")
    .sort((a, b) => a.at.localeCompare(b.at))
    .map((e) => {
      assert.ok(validate(e), JSON.stringify(validate.errors));
      assert.equal(e.pr, PR);
      const said = [e.decision, e.reviewer, e.action, e.reason, e.version_pr].filter(Boolean);
      return [e.event, e.at, said.length ? said.join(" ") : undefined];
    });

const TAG_SERVICES = `services:
  lib:
    type: cli
    repo: app
    path: packages/lib
    test: "true"
repos:
  app:
    services: [lib]
    path_mappings:
      packages/lib: lib
    ship: tag
    release_tag: "v*"
`;

/** A fixture workspace whose merged PR ships as v1.0.0, with the fake gh's *world* files added. */
const shipped = (world, fn) =>
  withFixtureWorkspace(
    async (fx) => {
      const dir = path.dirname(fx.ghLog);
      const extra = fs.mkdtempSync(path.join(os.tmpdir(), "world-"));
      writeFakes(extra, world);
      for (const f of ["timeline.json", "versionPr.json"])
        if (fs.existsSync(path.join(extra, f)))
          fs.copyFileSync(path.join(extra, f), path.join(dir, f));
      fs.rmSync(extra, { recursive: true });
      await withReporter(collectingReporter(), () =>
        initWorkspace({}, fx.workspace, { build: false }),
      );
      const open = await openPrs(fx.workspace, undefined, undefined, { wait: false });
      assert.equal(open.ok, true, open.lines.join("\n"));
      const base = defaultDeps();
      const run = async (cmd, args, ...rest) => {
        if (cmd === "git" && args.includes("--contains"))
          return { code: 0, stdout: "v1.0.0\n", stderr: "" };
        if (cmd === "git" && args.includes("for-each-ref"))
          return { code: 0, stdout: "2026-01-03T00:00:00Z\n", stderr: "" };
        return base.run(cmd, args, ...rest);
      };
      await fn(fx, { ...base, run });
    },
    { gate: true, merged: true, services: TAG_SERVICES },
  );

test("status passes log each PR step and the release batch once, at GitHub's times", () =>
  shipped({ timeline: NODES, versionPr }, async (fx, deps) => {
    await Promise.all([refreshPrStatus(fx.workspace, deps), refreshPrStatus(fx.workspace, deps)]);
    await refreshPrStatus(fx.workspace, deps);
    assert.deepEqual(stepLines(), WANT);
    const { run_id } = readMetricsEvents().find((e) => e.event === "pr.merged");
    assert.ok(run_id && readMetricsEvents().every((e) => !e.id || e.run_id === run_id));
  }));

test("a pass over an open PR adds only the steps since the last one", async () => {
  await withFixtureWorkspace(
    async (fx) => {
      const file = path.join(path.dirname(fx.ghLog), "timeline.json");
      await withReporter(collectingReporter(), () =>
        initWorkspace({}, fx.workspace, { build: false }),
      );
      const open = await openPrs(fx.workspace, undefined, undefined, { wait: false });
      assert.equal(open.ok, true, open.lines.join("\n"));
      for (const n of [1, 1, 5]) {
        fs.writeFileSync(file, JSON.stringify(NODES.slice(0, n)));
        await refreshPrStatus(fx.workspace);
      }
      assert.deepEqual(stepLines(), WANT.slice(0, 4));
      // Its PR file says it is open, so its last step runs to the report's now.
      const r = await metricsReport({ range: "all", workspace: path.basename(fx.workspace) });
      const { step, to } = r.timelineSteps.at(-1);
      assert.deepEqual([step, to], ["queue", r.to]);
    },
    { gate: true },
  );
});

test("a release with no version PR, or a timeline that can't be read, costs only its own lines", async () => {
  await shipped({}, async (fx, deps) => {
    const broken = async (cmd, args, ...rest) =>
      args.some((a) => a.includes("ReadyForReviewEvent"))
        ? { code: 1, stdout: "", stderr: "GraphQL: timeout" }
        : deps.run(cmd, args, ...rest);
    await refreshPrStatus(fx.workspace, { ...deps, run: broken });
    assert.deepEqual(
      readMetricsEvents()
        .map((e) => e.event)
        .filter((e) => /^(pr|release)/.test(e)),
      ["pr.open", "pr.merged", "release"],
    );
  });
});

test("a timeline the App is refused reruns as the person, who reads that owner's next ones", async () => {
  const calls = [];
  const run = async (_bin, args, _cwd, env, timeoutMs) => {
    calls.push([env?.GH_TOKEN ?? "person", timeoutMs]);
    return env
      ? { code: 1, stdout: "", stderr: "Resource not accessible by integration" }
      : { code: 0, stdout: JSON.stringify({ data: { resource: { createdAt: "x" } } }), stderr: "" };
  };
  for (const repo of ["refused/app", "refused/other", "fine/app"])
    assert.deepEqual((await prTimeline(PR, repo, run, "ghs_t")).steps, []);
  assert.deepEqual(calls, [
    ["ghs_t", 30_000],
    ["person", 30_000],
    ["person", 30_000],
    ["ghs_t", 30_000],
    ["person", 30_000],
  ]);
});

test("a PR GitHub gives nothing for can't be read, rather than having no steps", async () => {
  const run = async () => ({ code: 0, stdout: '{"data":{"resource":null}}', stderr: "" });
  await assert.rejects(prTimeline(PR, "o/app", run), /no such pull request/);
});

test("a dismissed approval keeps the line it had, and the dismissal is its own", async () => {
  const review = {
    __typename: "PullRequestReview",
    id: "V1",
    submittedAt: day("03:20:00"),
    author: { login: "octocat" },
  };
  const dismissal = {
    __typename: "ReviewDismissedEvent",
    id: "D1",
    createdAt: day("03:30:00"),
    previousReviewState: "APPROVED",
    review: { id: "V1", author: { login: "octocat" } },
  };
  const read = async (nodes) => {
    const data = { resource: { timelineItems: { nodes } } };
    const run = async () => ({ code: 0, stdout: JSON.stringify({ data }), stderr: "" });
    return (await prTimeline(PR, "o/app", run)).steps;
  };
  const before = await read([{ ...review, state: "APPROVED" }]);
  const after = await read([{ ...review, state: "DISMISSED" }, dismissal]);
  assert.equal(before[0].decision, "approved");
  assert.deepEqual(after, [
    ...before,
    {
      event: "pr.review",
      id: "D1",
      at: day("03:30:00.000"),
      decision: "dismissed",
      reviewer: "octocat",
    },
  ]);
  for (const s of after)
    assert.ok(validate({ v: 1, workspace: "a", pr: PR, ...s }), JSON.stringify(validate.errors));
});

const CONFIG = { config: "paths:\n  repos_root: ~/repos\n  workspaces_root: ~/ws\n" };

test("rebuild writes the lines a status pass does, and a second run adds none", async () => {
  await withSandboxHome(async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "steps-"));
    const git = (cwd, ...a) =>
      execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...a], { cwd });
    const work = path.join(root, "work");
    fs.mkdirSync(path.join(work, "stages/04_propose/output"), { recursive: true });
    git(work, "init", "-q", "-b", "main");
    const commit = (rel, body) => {
      fs.writeFileSync(path.join(work, rel), body);
      git(work, "add", "-A");
      git(work, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", rel);
    };
    commit("README.md", "x\n");
    git(work, "checkout", "-q", "-b", "me/ws-a");
    commit("stages/04_propose/output/pr-app.md", `---\nurl: ${PR}\n---\n`);
    commit("usage.json", JSON.stringify({ schema: 1, workspace: "ws-a", ticket: "SW-1" }));
    git(work, "checkout", "-q", "main");
    fs.mkdirSync(path.join(os.homedir(), "repos"));
    git(root, "clone", "-q", "--bare", work, "origin.git");
    git(
      root,
      "clone",
      "-q",
      path.join(root, "origin.git"),
      path.join(os.homedir(), "repos", "sandbox-workspace"),
    );
    // `release` lines are live only: this one is from before SW-1211.
    fs.mkdirSync(path.join(sandboxHome(), "metrics"), { recursive: true });
    const release = { event: "release", workspace: "ws-a", ticket: "SW-1", pr: PR, tag: "v1.0.0" };
    fs.writeFileSync(
      path.join(sandboxHome(), "metrics", "events-2026-01.jsonl"),
      `${JSON.stringify({ v: 1, at: "2026-01-03T00:00:00.000Z", ...release })}\n`,
    );
    const { gh } = writeFakes(path.join(root, "fakes"), {
      prState: "MERGED",
      timeline: NODES,
      versionPr,
    });
    const prev = process.env.WERKMEISTER_GH_BIN;
    process.env.WERKMEISTER_GH_BIN = gh;
    try {
      const { added } = await rebuildMetrics();
      assert.deepEqual(stepLines(), WANT);
      assert.deepEqual([added["pr.queue"], added["release.queue"]], [4, 1]);
      assert.equal((await rebuildMetrics()).total, 0);
    } finally {
      if (prev === undefined) delete process.env.WERKMEISTER_GH_BIN;
      else process.env.WERKMEISTER_GH_BIN = prev;
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, CONFIG);
});

// The report, from synthetic events.
const NOW = new Date("2026-01-08T00:00:00Z");
const ev = (at, event, workspace, extra = {}) => ({
  v: 1,
  at: day(at),
  event,
  workspace,
  ...extra,
});
const usage = (workspace, work_type) => ({
  workspace,
  work_type,
  ticket: null,
  closedAt: "2026-01-04T00:00:00Z",
  firstTurn: day("00:00:00"),
  estUsd: null,
  totals: { input: 0, output: 0, cacheCreation: 0, cacheRead: 0 },
  activeMinutes: 0,
  wallClockMinutes: 0,
  turns: 0,
});
const report = (events, { usages = [], open = [], workspace } = {}) =>
  flowMetrics({ events, open, usages }, "7d", NOW, workspace);
const stepsOf = (r, column) =>
  r.board
    .find((c) => c.column === column)
    .steps.map((s) => [s.step, s.count, s.p50Minutes, s.p90Minutes]);
const stage = (at, ws, name) => ev(at, "stage.done", ws, { stage: name, commit: `${ws}${at}` });

test("working splits by ICM stage, within one work type", () => {
  const a = [
    stage("01:00:00", "a", "01_research"),
    stage("02:00:00", "a", "02_spec"),
    stage("02:10:00", "a", "01_research"), // re-done after the spec
  ];
  const b = [stage("00:30:00", "b", "01_research")];
  const one = report([...a, ...b], { usages: [usage("a", "feature"), usage("b", "feature")] });
  assert.deepEqual(stepsOf(one, "working"), [
    ["01_research", 2, 30, 70],
    ["02_spec", 1, 60, 60],
  ]);
  const two = report([...a, ...b], { usages: [usage("a", "feature"), usage("b", "spike")] });
  assert.deepEqual(stepsOf(two, "working"), [], "stages of two work types aren't pooled");
  const working = (t) => two.byWorkType[t].columns[0].steps.map((s) => [s.step, s.p50Minutes]);
  assert.deepEqual(working("feature"), [
    ["01_research", 70],
    ["02_spec", 60],
  ]);
  assert.deepEqual(working("spike"), [["01_research", 30]]);
});

const pr = (at, event, extra = {}) => ev(at, event, "a", { pr: PR, ...extra });
const queue = (at, action, reason) =>
  pr(at, "pr.queue", { id: `q${at}`, action, ...(reason && { reason }) });
const review = (at, reviewer, decision) =>
  pr(at, "pr.review", { id: `v${at}`, reviewer, decision });
const FULL = [
  pr("01:00:00", "pr.open"),
  pr("01:10:00", "pr.ready", { id: "r1" }),
  pr("01:30:00", "ci.result", { commit: "c1", result: "ok", duration_ms: 600_000 }),
  review("01:40:00", "x", "changes_requested"),
  review("01:50:00", "y", "approved"), // x still wants changes
  review("02:00:00", "x", "approved"),
  review("02:05:00", "x", "commented"),
  queue("02:10:00", "enqueued"),
  queue("02:20:00", "dequeued", "failed"),
  queue("02:30:00", "enqueued"),
  queue("02:39:59", "dequeued", "merged"),
  pr("02:40:00", "pr.merged"),
  pr("03:40:00", "release.queue", { tag: "v1", version_pr: VERSION_PR }),
  pr("04:00:00", "release", { tag: "v1" }),
];

test("pr-open and awaiting-release split by PR step, a failed queue try staying in the queue", () => {
  // Racing writers can log a line twice.
  const r = report([...FULL, ...FULL], { usages: [usage("a", "feature")], workspace: "a" });
  assert.deepEqual(stepsOf(r, "pr-open"), [
    ["draft", 1, 10, 10],
    ["ci", 1, 20, 20],
    ["review", 1, 30, 30],
    ["approved", 1, 10, 10],
    ["queue", 1, 30, 30],
  ]);
  assert.deepEqual(stepsOf(r, "awaiting-release"), [
    ["batch", 1, 60, 60],
    ["releasing", 1, 20, 20],
  ]);
  const { seconds, steps } = r.waitsByWeek[0];
  const { batch, releasing, ...open } = steps;
  assert.equal(
    Object.values(open).reduce((a, s) => a + s, 0),
    seconds.pr,
  );
  assert.equal(batch + releasing, seconds.release);
  assert.deepEqual(
    r.timelineSteps.map((s) => [s.step, s.from.slice(11, 16), s.to.slice(11, 16)]),
    [
      ["draft", "01:00", "01:10"],
      ["ci", "01:10", "01:30"],
      ["review", "01:30", "02:00"],
      ["approved", "02:00", "02:10"],
      ["queue", "02:10", "02:40"],
      ["batch", "02:40", "03:40"],
      ["releasing", "03:40", "04:00"],
    ],
  );
});

test("a first CI result logged long after the opening is a later head's: only its own time is CI", () => {
  const r = report(
    [
      pr("01:00:00", "pr.open"),
      pr("09:00:00", "ci.result", { commit: "c2", result: "ok", duration_ms: 600_000 }),
      review("10:00:00", "x", "approved"),
      pr("10:30:00", "pr.merged"),
    ],
    { usages: [usage("a", "feature")] },
  );
  assert.deepEqual(stepsOf(r, "pr-open"), [
    ["ci", 1, 10, 10],
    ["review", 1, 530, 530],
    ["approved", 1, 30, 30],
  ]);
});

test("a PR from before the step events keeps its column, with no steps", () => {
  const old = FULL.filter((e) => !e.id && e.event !== "release.queue");
  const r = report(old, { usages: [usage("a", "feature")], workspace: "a" });
  assert.deepEqual([stepsOf(r, "pr-open"), stepsOf(r, "awaiting-release")], [[], []]);
  assert.equal(r.board[2].p50Minutes, 100);
  assert.deepEqual(r.timelineSteps, []);
  assert.ok(Object.values(r.waitsByWeek[0].steps).every((s) => s === 0));
});

test("a manual dequeue leaves the queue, a failed one never queued again too; an open PR runs to now", () => {
  const card = {
    workspace: "a",
    ticket: null,
    stage: null,
    firstTurn: null,
    lifecycle: "pr-open",
    openPrs: [PR],
  };
  // One closed without a merge has no end to run to, though its replacement is open.
  const closed = [pr("01:00:00", "pr.open"), review("02:00:00", "x", "approved")];
  const replaced = { open: [{ ...card, openPrs: [VERSION_PR] }], workspace: "a" };
  assert.deepEqual(report(closed, replaced).timelineSteps, []);
  const last = (events) =>
    report([pr("01:00:00", "pr.open"), ...events], {
      open: [card],
      workspace: "a",
    }).timelineSteps.at(-1);
  const to = NOW.toISOString();
  for (const reason of ["manual", "failed"])
    assert.deepEqual(last([queue("02:00:00", "enqueued"), queue("03:00:00", "dequeued", reason)]), {
      step: "review",
      pr: PR,
      from: day("03:00:00.000"),
      to,
    });
  // A dismissed approval waits for review again.
  assert.deepEqual(
    last([review("02:00:00", "x", "approved"), review("03:00:00", "x", "dismissed")]),
    { step: "review", pr: PR, from: day("03:00:00.000"), to },
  );
  // Back to draft while approved is a draft.
  const back = [review("02:00:00", "x", "approved"), pr("04:00:00", "pr.draft", { id: "d1" })];
  assert.deepEqual(last(back), { step: "draft", pr: PR, from: day("04:00:00.000"), to });
});
