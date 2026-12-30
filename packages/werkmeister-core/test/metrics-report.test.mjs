// SW-781: the `metrics` report. A fixture event log gives the § Definitions numbers for each
// wait cause, the board, cycle/lead and the rollups; the loader reads only the temp HOME.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { metricsPath, recordEvent } from "../dist/metrics.js";
import { flowMetrics, metricsReport } from "../dist/metrics_report.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const NOW = new Date("2026-11-20T12:00:00.000Z"); // a Friday: its ISO week starts 2026-11-16
const ev = (at, event, workspace, extra = {}) => ({ v: 1, at, event, workspace, ...extra });
const PR = (n) => `https://github.com/o/app/pull/${n}`;

const EVENTS = [
  // ws-a: closed, first turn 08:00 on 11-16.
  ev("2026-11-16T07:45:00Z", "issue.start", "ws-a", { ticket: "SW-1" }),
  ev("2026-11-16T07:30:00Z", "issue.start", "ws-a", { ticket: "SW-1" }), // before its first turn; the earliest counts
  ev("2026-11-15T12:00:00Z", "answer", "ws-a", { session: "s", waited_s: 99999 }), // before its first turn: a reused name's earlier run
  ev("2026-11-16T09:00:00Z", "answer", "ws-a", { session: "s", waited_s: 600 }),
  ev("2026-11-16T09:30:00Z", "queue.admit", "ws-a", { feature: "a", waited_s: 300 }),
  ev("2026-11-16T10:00:00Z", "gate.start", "ws-a", { run: "a1", retry: 0 }),
  ev("2026-11-16T10:02:00Z", "gate.end", "ws-a", { run: "a1", exit: 75 }),
  ev("2026-11-16T10:05:00Z", "gate.start", "ws-a", { run: "a2", retry: 1 }),
  ev("2026-11-16T10:06:00Z", "gate.end", "ws-a", { run: "a2", exit: 75 }),
  ev("2026-11-16T10:10:00Z", "gate.start", "ws-a", { run: "a3", retry: 2 }),
  ev("2026-11-16T10:11:30Z", "gate.end", "ws-a", { run: "a3", exit: 0 }),
  ev("2026-11-16T10:15:00Z", "pr.open", "ws-a", { ticket: "SW-1", pr: PR(1) }),
  ev("2026-11-16T10:45:00Z", "pr.merged", "ws-a", { ticket: "SW-1", pr: PR(1) }),
  ev("2026-11-16T11:45:00Z", "release", "ws-a", { ticket: "SW-1", pr: PR(1), tag: "v1" }),
  // ws-b: closed, first turn 08:00 on 11-17; its first finished gate run fails (exit 1, not a wait).
  ev("2026-11-17T10:00:00Z", "gate.start", "ws-b", { run: "b1", retry: 0 }),
  ev("2026-11-17T10:05:00Z", "gate.end", "ws-b", { run: "b1", exit: 1 }),
  ev("2026-11-17T10:20:00Z", "gate.start", "ws-b", { run: "b2", retry: 1 }),
  ev("2026-11-17T10:25:00Z", "gate.end", "ws-b", { run: "b2", exit: 0 }),
  ev("2026-11-17T11:00:00Z", "pr.open", "ws-b", { pr: PR(2) }),
  ev("2026-11-17T12:00:00Z", "pr.merged", "ws-b", { pr: PR(2) }), // no release: no tag
  // ws-old: ten days back, outside 7d.
  ev("2026-11-10T12:00:00Z", "answer", "ws-old", { session: "o", waited_s: 1000 }),
  // Open cards.
  ev("2026-11-19T12:00:00Z", "pr.open", "ws-c", { pr: PR(3) }),
  ev("2026-11-20T09:00:00Z", "pr.open", "ws-e", { pr: PR(5) }),
  ev("2026-11-20T10:00:00Z", "pr.merged", "ws-e", { pr: PR(5) }),
];

const card = (o) => ({
  ticket: null,
  stage: null,
  firstTurn: null,
  prFileAt: null,
  askAt: null,
  waitingSince: null,
  ...o,
});
const OPEN = [
  card({
    workspace: "ws-c",
    lifecycle: "pr-open",
    firstTurn: "2026-11-18T00:00:00Z",
    askAt: "2026-11-20T11:00:00Z",
  }),
  card({
    workspace: "ws-d",
    lifecycle: "ready",
    prFileAt: "2026-11-20T11:30:00Z",
    waitingSince: "2026-11-20T11:50:00Z",
  }),
  card({ workspace: "ws-e", lifecycle: "merged" }),
  card({
    workspace: "ws-f",
    ticket: "SW-6",
    lifecycle: "working",
    stage: { index: 2, total: 4, name: "spec" },
    firstTurn: "2026-11-20T06:00:00Z",
  }),
];

const usage = (workspace, closedAt, firstTurn, estUsd, totals, activeMinutes, wall, turns) => ({
  workspace,
  ticket: null,
  closedAt,
  firstTurn,
  estUsd,
  totals,
  activeMinutes,
  wallClockMinutes: wall,
  turns,
});
const USAGES = [
  usage(
    "ws-a",
    "2026-11-16T12:00:00Z",
    "2026-11-16T08:00:00Z",
    1.5,
    { input: 100, output: 50, cacheCreation: 100, cacheRead: 800 },
    30,
    240,
    10,
  ),
  usage(
    "ws-b",
    "2026-11-17T13:00:00Z",
    "2026-11-17T08:00:00Z",
    null,
    { input: 10, output: 5, cacheCreation: 0, cacheRead: 90 },
    20,
    300,
    4,
  ),
  usage(
    "ws-old",
    "2026-10-01T00:00:00Z",
    null,
    9,
    { input: 1, output: 1, cacheCreation: 1, cacheRead: 1 },
    1,
    1,
    1,
  ),
];

const report = (range) => flowMetrics({ events: EVENTS, open: OPEN, usages: USAGES }, range, NOW);
const zero = { person: 0, capacity: 0, pr: 0, gateRetry: 0, release: 0 };
// SW-1211: no PR here has a step event.
const noSteps = { draft: 0, ci: 0, review: 0, approved: 0, queue: 0, batch: 0, releasing: 0 };

test("each wait cause sums by § Definitions, in the week its wait ended", () => {
  const r = report("7d");
  // person 600 (not the pre-first-turn 99999); capacity 300; pr 30+60+60 min; gate retries 120+60 s
  // (exit 75 only, not ws-b's exit 1); release 60 min.
  const week = { person: 600, capacity: 300, pr: 9000, gateRetry: 180, release: 3600 };
  assert.deepEqual(r.waits, week);
  assert.deepEqual(r.waitsByWeek, [
    { week: "2026-11-09", seconds: zero, steps: noSteps },
    { week: "2026-11-16", seconds: week, steps: noSteps },
  ]);
  assert.equal(r.from, "2026-11-13T12:00:00.000Z");
  assert.equal(r.to, NOW.toISOString());
});

test("the range keeps only waits that ended inside it, with no week gaps", () => {
  assert.equal(report("7d").waits.person, 600);
  const month = report("30d");
  assert.equal(month.waits.person, 1600);
  assert.deepEqual(
    month.waitsByWeek.map((w) => w.week),
    ["2026-10-19", "2026-10-26", "2026-11-02", "2026-11-09", "2026-11-16"],
  );
  assert.equal(month.waitsByWeek[3].seconds.person, 1000);
  const all = report("all");
  assert.equal(all.from, null);
  assert.equal(all.waits.person, 1600);
  assert.deepEqual(
    all.waitsByWeek.map((w) => w.week),
    ["2026-11-09", "2026-11-16"],
  );
});

test("cycle runs issue.start (else first turn) → merge, lead first turn → release, or → merge with no tag", () => {
  const r = report("7d");
  assert.deepEqual(r.tickets, [
    {
      ticket: "SW-1",
      workspace: "ws-a",
      firstTurn: "2026-11-16T08:00:00Z",
      inProgressAt: "2026-11-16T07:30:00Z",
      mergedAt: "2026-11-16T10:45:00Z",
      releasedAt: "2026-11-16T11:45:00Z",
      cycleMinutes: 195,
      leadMinutes: 225,
      workType: "unknown",
    },
    {
      ticket: "ws-b",
      workspace: "ws-b",
      firstTurn: "2026-11-17T08:00:00Z",
      inProgressAt: null,
      mergedAt: "2026-11-17T12:00:00Z",
      releasedAt: null,
      cycleMinutes: 240,
      leadMinutes: 240,
      workType: "unknown",
    },
  ]);
  assert.deepEqual(r.cycle, { p50Minutes: 195, p90Minutes: 240 });
  assert.deepEqual(r.lead, { p50Minutes: 225, p90Minutes: 240 });
});

test("gate first-pass rate counts each workspace's first run that finished (exit ≠ 75)", () => {
  assert.deepEqual(report("7d").gate, { firstPassRate: 0.5, passed: 1, workspaces: 2 });
  assert.deepEqual(flowMetrics({ events: [], open: [], usages: [] }, "7d", NOW).gate, {
    firstPassRate: null,
    passed: 0,
    workspaces: 0,
  });
});

test("standards counts, per standard and strategy, the sessions that loaded it in time (SW-1683)", () => {
  const load = (session, standard, loaded, edits, stale_edits = 0, over = {}) =>
    ev("2026-11-18T10:00:00Z", "standard.load", "ws-s", {
      ...{ session, standard, strategy: "icm", loaded, edits, stale_edits },
      ...over,
    });
  const events = [
    load("s1", "testing", "before", 4, 2),
    load("s2", "testing", "after", 1),
    load("s3", "testing", "never", 1),
    load("s4", "testing", "before", 3, 0, { strategy: "jit" }),
    load("s5", "testing", "never", 0), // no edit it governs: neither in time nor late
    load("s1", "cli", "never", 2),
    load("s1", "cli", "never", 2), // a close-out retry can log the session again
    load("s0", "cli", "before", 1, 0, { at: "2026-11-01T10:00:00Z" }), // outside 7d
  ];
  const input = { events, open: [], usages: [] };
  const none = { sessions: 0, before: 0, after: 0, never: 0, compacted: 0, noEdits: 0 };
  const jit = { ...none, sessions: 1, before: 1 };
  const icm = { sessions: 3, before: 1, after: 1, never: 1, compacted: 1, noEdits: 1 };
  const cli = { ...none, sessions: 1, never: 1 };
  assert.deepEqual(flowMetrics(input, "7d", NOW).standards, {
    cli: { ...cli, byStrategy: { icm: cli } },
    testing: { ...icm, sessions: 4, before: 2, byStrategy: { icm, jit } },
  });
  assert.equal(flowMetrics(input, "30d", NOW).standards.cli.before, 1);
  assert.deepEqual(report("7d").standards, {});
});

test("the board: four columns, age against each column's past p50/p90, one wait per card", () => {
  const r = report("7d");
  assert.deepEqual(
    r.board.map((c) => [c.column, c.wip, c.p50Minutes, c.p90Minutes]),
    [
      ["working", 1, 120, 120], // ws-a, ws-b: first turn → first gate.start
      ["ready", 1, 15, 60], // first gate.start → first pr.open
      ["pr-open", 1, 60, 60], // ws-a 30, ws-b 60, ws-e 60 (ws-e is past pr-open)
      ["awaiting-release", 1, 60, 60], // ws-a merge → release; ws-e is still in it
    ],
  );
  const [working, ready, prOpen, awaiting] = r.board.map((c) => c.cards[0]);
  assert.deepEqual(working, {
    workspace: "ws-f",
    ticket: "SW-6",
    stage: { index: 2, total: 4, name: "spec" },
    enteredAt: "2026-11-20T06:00:00Z",
    ageMinutes: 360,
    overP90: true,
    workType: "unknown",
    p90Pooled: true, // no run has a type: every card reads the pooled p90
    wait: null,
  });
  // No gate run yet: entered ready at the PR-file edit; capacity is its only wait.
  assert.equal(ready.enteredAt, "2026-11-20T11:30:00Z");
  assert.deepEqual(ready.wait, { cause: "capacity", since: "2026-11-20T11:50:00Z", minutes: 10 });
  // A person's open ask outranks the PR wait.
  assert.equal(prOpen.ageMinutes, 1440);
  assert.equal(prOpen.overP90, true);
  assert.deepEqual(prOpen.wait, { cause: "person", since: "2026-11-20T11:00:00Z", minutes: 60 });
  assert.equal(awaiting.workspace, "ws-e");
  assert.deepEqual(awaiting.wait, {
    cause: "release",
    since: "2026-11-20T10:00:00Z",
    minutes: 120,
  });
  assert.equal(awaiting.overP90, true);
});

test("usage sums the snapshots closed in the range", () => {
  const { byPerson, byProject, byModel, ...sum } = report("7d").usage;
  const want = {
    workspaces: 2,
    estUsd: 1.5,
    costUnknown: 1,
    tokens: { input: 110, output: 55, cacheCreation: 100, cacheRead: 890 },
    cacheReadShare: 890 / 1100,
    activeMinutes: 50,
    wallClockMinutes: 540,
    turns: 14,
  };
  assert.deepEqual(sum, want);
  // No ticket and no `by` (rebuild never ran): one "none" project and one "unknown" person.
  assert.deepEqual(byProject, { none: want });
  assert.deepEqual(Object.keys(byPerson), ["unknown"]);
  assert.deepEqual(byModel, {});
  assert.equal(report("all").usage.workspaces, 3);
});

// SW-1104: the team rollups and deployment frequency.
test("usage rolls up per person, project and model, and releases count distinct (repo, tag)", () => {
  const ZERO = { input: 0, output: 0, cacheCreation: 0, cacheRead: 0 };
  const u = (workspace, ticket, by, estUsd, firstTurn, closedAt, byModel) => ({
    ...usage(workspace, closedAt, firstTurn, estUsd, ZERO, 10, 20, 3),
    ticket,
    ...(by && { by }),
    byModel,
  });
  const m = (model, input, estUsd) => ({ model, totals: { ...ZERO, input }, estUsd });
  const r = flowMetrics(
    {
      events: [
        ev("2026-11-17T10:00:00Z", "pr.merged", "t-a", { pr: PR(1) }),
        ev("2026-11-17T11:00:00Z", "release", "t-a", { pr: PR(1), tag: "v1" }),
        ev("2026-11-18T05:00:00Z", "pr.merged", "t-b", { pr: PR(2) }),
        ev("2026-11-18T06:00:00Z", "release", "t-b", { pr: PR(2), tag: "v1" }), // same tag, same repo
        ev("2026-11-18T07:00:00Z", "release", "t-c", {
          pr: "https://github.com/o/web/pull/3",
          tag: "v1", // same tag, other repo
        }),
      ],
      open: [],
      usages: [
        u("t-a", "SW-1", "a@x", 2, "2026-11-17T01:00:00Z", "2026-11-17T12:00:00Z", [
          m("opus", 5, 2),
        ]),
        u("t-b", "SW-2", "b@x", 1, "2026-11-18T00:00:00Z", "2026-11-18T08:00:00Z", [
          m("opus", 1, 0.5),
          m("haiku", 2, 0.5),
        ]),
        u("t-c", null, undefined, null, "2026-11-18T01:00:00Z", "2026-11-18T09:00:00Z", []),
      ],
    },
    "7d",
    NOW,
  );
  assert.deepEqual(r.releases, {
    total: 2,
    byWeek: [
      { week: "2026-11-09", count: 0 },
      { week: "2026-11-16", count: 2 },
    ],
  });
  assert.deepEqual(Object.keys(r.usage.byPerson).sort(), ["a@x", "b@x", "unknown"]);
  assert.equal(r.usage.byPerson["a@x"].estUsd, 2);
  assert.deepEqual(r.usage.byPerson["a@x"].lead, { p50Minutes: 600, p90Minutes: 600 });
  assert.deepEqual(r.usage.byPerson["b@x"].lead, { p50Minutes: 360, p90Minutes: 360 });
  assert.equal(r.usage.byProject.SW.workspaces, 2);
  assert.equal(r.usage.byProject.SW.estUsd, 3);
  assert.equal(r.usage.byProject.none.workspaces, 1);
  assert.deepEqual(r.usage.byModel, {
    opus: { tokens: { ...ZERO, input: 6 }, estUsd: 2.5 },
    haiku: { tokens: { ...ZERO, input: 2 }, estUsd: 0.5 },
  });
});

const NO_TOKENS = { input: 0, output: 0, cacheCreation: 0, cacheRead: 0 };

test("a reused name open again drops only the old run's events, even with its transcripts pruned", () => {
  const r = flowMetrics(
    {
      events: [
        ev("2026-10-31T00:00:00Z", "pr.open", "ws-r", { pr: PR(7) }), // the closed run
        ev("2026-11-19T00:00:00Z", "pr.open", "ws-r", { pr: PR(8) }), // this run, before its oldest transcript left
      ],
      open: [card({ workspace: "ws-r", lifecycle: "pr-open", firstTurn: "2026-11-19T06:00:00Z" })],
      usages: [
        usage("ws-r", "2026-11-01T00:00:00Z", "2026-10-30T00:00:00Z", 1, NO_TOKENS, 0, 0, 0),
      ],
    },
    "7d",
    NOW,
  );
  assert.equal(r.board[2].cards[0].enteredAt, "2026-11-19T00:00:00Z");
});

// SW-997: a racing `pr watch` and `pr status` can write one pr.* / release line twice.
const LIFECYCLE = [
  ev("2026-11-18T10:00:00Z", "pr.open", "ws-d", { pr: PR(20) }),
  ev("2026-11-18T10:30:00Z", "pr.merged", "ws-d", { pr: PR(20) }),
  ev("2026-11-18T11:30:00Z", "release", "ws-d", { pr: PR(20), tag: "v2" }),
];
const waitsOf = (events) => flowMetrics({ events, open: [], usages: [] }, "all", NOW).waits;

test("identical pr.open, pr.merged and release lines count once", () => {
  const once = waitsOf(LIFECYCLE);
  assert.deepEqual([once.pr, once.release], [1800, 3600]);
  assert.deepEqual(waitsOf([...LIFECYCLE, ...LIFECYCLE]), once);
});

test("distinct PRs and other events are not collapsed", () => {
  const other = [
    ev("2026-11-18T10:00:00Z", "pr.open", "ws-f", { pr: PR(21) }),
    ev("2026-11-18T10:10:00Z", "pr.merged", "ws-f", { pr: PR(21) }),
  ];
  assert.equal(waitsOf([...LIFECYCLE, ...other]).pr, 1800 + 600);
  const answer = ev("2026-11-18T09:00:00Z", "answer", "ws-d", { session: "s", waited_s: 60 });
  assert.equal(waitsOf([answer, { ...answer }]).person, 120);
});

test("metricsReport counts a doubled pr.merged line in the temp-HOME log once", async () => {
  await withSandboxHome(
    async (home) => {
      const file = metricsPath(LIFECYCLE[0].at);
      assert.ok(file.startsWith(`${home}${path.sep}`), file);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const lines = [...LIFECYCLE, LIFECYCLE[1]].map((e) => JSON.stringify(e)).join("\n");
      fs.writeFileSync(file, `${lines}\n`);
      fs.mkdirSync(path.join(os.homedir(), "ws"), { recursive: true });
      assert.equal((await metricsReport({ range: "all" }, NOW)).waits.pr, 1800);
    },
    { config: "paths:\n  repos_root: ~/repos\n  workspaces_root: ~/ws\n" },
  );
});

test("a reused name's cycle starts at its own run's issue.start, not the earlier run's", () => {
  const r = flowMetrics(
    {
      events: [
        ev("2026-10-30T12:00:00Z", "issue.start", "ws-q", { ticket: "SW-9" }), // the earlier run
        ev("2026-11-17T07:00:00Z", "issue.start", "ws-q", { ticket: "SW-9" }),
        ev("2026-11-17T10:00:00Z", "pr.merged", "ws-q", { pr: PR(9) }),
      ],
      open: [],
      usages: [
        usage("ws-q", "2026-11-01T00:00:00Z", "2026-10-30T00:00:00Z", 1, NO_TOKENS, 0, 0, 0),
        usage("ws-q", "2026-11-18T00:00:00Z", "2026-11-17T08:00:00Z", 1, NO_TOKENS, 0, 0, 0),
      ],
    },
    "7d",
    NOW,
  );
  assert.deepEqual(
    r.tickets.map((t) => [t.inProgressAt, t.cycleMinutes, t.leadMinutes]),
    [["2026-11-17T07:00:00Z", 180, 120]],
  );
});

const git = (cwd, ...a) =>
  execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...a], {
    cwd,
    env: Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !/^GIT_(DIR|WORK_TREE|COMMON_DIR)$/.test(k)),
    ), // a caller's GIT_DIR beats cwd (SW-520)
    encoding: "utf8",
  });

test("metricsReport reads the log, workspace folders and local record branches under the temp HOME", async () => {
  await withSandboxHome(
    async (home) => {
      const at = "2026-11-20T10:00:00.000Z";
      assert.ok(metricsPath(at).startsWith(`${home}${path.sep}`), metricsPath(at));
      assert.ok(recordEvent({ event: "pr.open", workspace: "ws-open", pr: PR(9) }, at));

      const ws = path.join(os.homedir(), "ws");
      const open = path.join(ws, "ws-open");
      fs.mkdirSync(path.join(open, ".werkmeister"), { recursive: true });
      // SW-1212: a hand-edited capital is the same type as the lowercased event lines.
      fs.writeFileSync(
        path.join(open, ".werkmeister", "workspace.yml"),
        "issue_id: SW-9\nwork_type: Bugfix\n",
      );
      fs.mkdirSync(path.join(open, "stages", "04_propose", "output"), { recursive: true });
      fs.writeFileSync(
        path.join(open, "stages", "04_propose", "output", "pr-app.md"),
        `---\nrepo: o/app\nbranch: me/ws-open\nbase: main\nstatus: open\nurl: ${PR(9)}\n---\n# feat\n`,
      );
      // An open ask, and a crashed busy record that readSessions would delete: this tool only reads.
      const sessions = path.join(open, ".werkmeister", "sessions");
      fs.mkdirSync(sessions);
      const askAt = "2026-11-20T11:00:00.000Z";
      fs.writeFileSync(
        path.join(sessions, "s1.json"),
        JSON.stringify({
          status: "idle",
          at: askAt,
          ask: { kind: "question", what: "?", at: askAt, source: "session" },
        }),
      );
      const stale = path.join(sessions, "s2.json");
      fs.writeFileSync(stale, JSON.stringify({ status: "busy", at: "2026-11-01T00:00:00.000Z" }));
      const closedUsage = {
        schema: 1,
        workspace: "ws-closed",
        ticket: "SW-8",
        closedAt: "2026-11-19T00:00:00.000Z",
        firstTurn: null,
        estUsd: 2,
        totals: { input: 1, output: 1, cacheCreation: 0, cacheRead: 0 },
        activeMinutes: 5,
        wallClockMinutes: 10,
        turns: 3,
      };
      const closed = path.join(ws, "ws-closed");
      fs.mkdirSync(closed, { recursive: true });
      fs.writeFileSync(path.join(closed, "closeout.md"), "closed\n");
      fs.writeFileSync(path.join(closed, "usage.json"), JSON.stringify(closedUsage));
      // SW-1212: a closed folder still on disk is typed from its own yml, no rebuild needed.
      fs.mkdirSync(path.join(closed, ".werkmeister"));
      fs.writeFileSync(path.join(closed, ".werkmeister", "workspace.yml"), "work_type: refactor\n");

      // The shared checkout: main has no usage.json; ws-closed's branch duplicates the folder copy.
      const repo = path.join(os.homedir(), "repos", "werkmeister-workspace");
      fs.mkdirSync(repo, { recursive: true });
      git(repo, "init", "-q", "-b", "main");
      git(repo, "config", "user.email", "t@t");
      git(repo, "config", "user.name", "t");
      fs.writeFileSync(path.join(repo, "README.md"), "x\n");
      git(repo, "add", "-A");
      git(repo, "commit", "-q", "-m", "init");
      for (const u of [closedUsage, { ...closedUsage, workspace: "ws-gone", estUsd: 3 }]) {
        git(repo, "checkout", "-q", "-b", `me/${u.workspace}`, "main");
        fs.writeFileSync(path.join(repo, "usage.json"), `${JSON.stringify(u, null, 2)}\n`);
        git(repo, "add", "-A");
        git(repo, "commit", "-q", "-m", "usage");
      }

      const r = await metricsReport({ range: "all" }, NOW);
      const prOpen = r.board.find((c) => c.column === "pr-open");
      assert.equal(prOpen.wip, 1);
      assert.equal(prOpen.cards[0].workspace, "ws-open");
      assert.equal(prOpen.cards[0].ticket, "SW-9");
      assert.equal(prOpen.cards[0].enteredAt, at);
      assert.deepEqual(prOpen.cards[0].wait, { cause: "person", since: askAt, minutes: 60 });
      assert.ok(fs.existsSync(stale), "a read never deletes a session record");
      assert.equal(r.usage.workspaces, 2, "ws-closed once, plus ws-gone from its branch");
      assert.equal(r.usage.estUsd, 5);
      assert.equal((await metricsReport({}, NOW)).range, "7d");
      assert.equal(prOpen.cards[0].workType, "bugfix");
      assert.deepEqual(
        Object.fromEntries(Object.entries(r.byWorkType).map(([t, s]) => [t, s.usage.workspaces])),
        { bugfix: 0, refactor: 1, unknown: 1 }, // ws-gone has only its branch copy and no cache row
      );
    },
    { config: "paths:\n  repos_root: ~/repos\n  workspaces_root: ~/ws\n" },
  );
});

// SW-782: a Flow card's timeline is its workspace's current run.
test("a workspace's timeline keeps its own run's events, oldest first, and only when asked for", () => {
  const input = { events: EVENTS, open: OPEN, usages: USAGES };
  assert.equal("timeline" in flowMetrics(input, "7d", NOW), false);
  const tl = flowMetrics(input, "7d", NOW, "ws-a").timeline;
  // The 11-15 answer predates ws-a's first turn (an earlier run); issue.start is not a timeline event.
  assert.deepEqual(
    tl.map((e) => e.event),
    [
      "start",
      "answer",
      "queue.admit",
      "gate.start",
      "gate.end",
      "gate.start",
      "gate.end",
      "gate.start",
      "gate.end",
      "pr.open",
      "pr.merged",
      "release",
    ],
  );
  assert.deepEqual(tl[0], { at: "2026-11-16T08:00:00Z", event: "start" }, "the run's first turn");
  assert.deepEqual(tl[1], { at: "2026-11-16T09:00:00Z", event: "answer", waitedS: 600 });
  assert.deepEqual(tl[4], { at: "2026-11-16T10:02:00Z", event: "gate.end", exit: 75 });
  assert.equal(tl[9].pr, PR(1));
  assert.deepEqual(flowMetrics(input, "7d", NOW, "nope").timeline, []);
});

test("agentByDay buckets session active minutes by their first turn's UTC day (SW-783)", () => {
  const closed = (workspace, closedAt, activeMinutes, sessions) => ({
    ...usage(
      workspace,
      closedAt,
      null,
      null,
      { input: 0, output: 0, cacheCreation: 0, cacheRead: 0 },
      activeMinutes,
      0,
      0,
    ),
    ...(sessions ? { sessions } : {}),
  });
  const input = {
    events: [],
    open: [
      card({
        workspace: "ws-o",
        lifecycle: "working",
        sessions: [
          { firstTurn: "2026-11-19T23:50:00Z", activeMinutes: 40 }, // crosses midnight: all on 11-19
          { firstTurn: "2026-11-20T08:00:00Z", activeMinutes: 15 },
          { firstTurn: null, activeMinutes: 99 },
          { firstTurn: "2026-11-20T09:00:00Z", activeMinutes: null },
        ],
      }),
    ],
    usages: [
      closed("ws-s", "2026-11-18T12:00:00Z", 999, [
        { firstTurn: "2026-11-15T10:00:00Z", activeMinutes: 20 },
        { firstTurn: "2026-11-17T10:00:00Z", activeMinutes: 25 },
        { firstTurn: "2026-11-01T10:00:00Z", activeMinutes: 70 }, // before 7d
      ]),
      closed("ws-n", "2026-11-17T18:00:00Z", 5), // no sessions: counts on its closedAt day
    ],
  };
  const r = flowMetrics(input, "7d", NOW);
  // 7d back from Fri 12:00 is 11-13 12:00, snapped to 11-13: eight days through today.
  assert.deepEqual(r.agentByDay, [
    { day: "2026-11-13", activeMinutes: 0 },
    { day: "2026-11-14", activeMinutes: 0 },
    { day: "2026-11-15", activeMinutes: 20 },
    { day: "2026-11-16", activeMinutes: 0 },
    { day: "2026-11-17", activeMinutes: 30 },
    { day: "2026-11-18", activeMinutes: 0 },
    { day: "2026-11-19", activeMinutes: 40 },
    { day: "2026-11-20", activeMinutes: 15 },
  ]);
  const all = flowMetrics(input, "all", NOW).agentByDay;
  assert.deepEqual(all[0], { day: "2026-11-01", activeMinutes: 70 });
  assert.equal(all.length, 20);
  assert.deepEqual(flowMetrics({ events: [], open: [], usages: [] }, "all", NOW).agentByDay, []);

  // ws-s reopened under the same name: its folder's live transcripts still hold the closed run's
  // 11-17 session, which its usage.json already counted.
  const reused = flowMetrics(
    {
      ...input,
      open: [
        card({
          workspace: "ws-s",
          lifecycle: "working",
          sessions: [
            { firstTurn: "2026-11-17T10:00:00Z", activeMinutes: 25 },
            { firstTurn: "2026-11-19T13:00:00Z", activeMinutes: 10 },
          ],
        }),
      ],
    },
    "7d",
    NOW,
  ).agentByDay;
  assert.deepEqual(reused[4], { day: "2026-11-17", activeMinutes: 30 });
  assert.deepEqual(reused[6], { day: "2026-11-19", activeMinutes: 10 });
});

// SW-1212: slicing by work type. Runs start 2026-11-18, one an hour; *working* minutes to the first
// gate, then 5 min ready, then *prOpen* minutes to the merge. No release, so awaiting-release is empty.
const typedRun = (ws, type, i, working, prOpen) => {
  const first = Date.parse("2026-11-18T00:00:00Z") + i * 3_600_000;
  const at = (min) => new Date(first + min * 60_000).toISOString();
  return {
    events: [
      ev(at(0), "workspace.create", ws, { duration_ms: 1, result: "ok", work_type: type }),
      ev(at(working), "gate.start", ws, { run: `${ws}-g`, retry: 0 }),
      ev(at(working + 1), "gate.end", ws, { run: `${ws}-g`, exit: 0 }),
      ev(at(working + 5), "pr.open", ws, { pr: PR(ws) }),
      ev(at(working + 5 + prOpen), "pr.merged", ws, { pr: PR(ws) }),
    ],
    usage: usage(ws, at(working + prOpen + 15), at(0), 1, NO_TOKENS, 1, 1, 1),
  };
};
const typedRuns = [
  ...[0, 1, 2, 3, 4].map((k) => typedRun(`bug-${k}`, "bugfix", k, 20 + 10 * k, 10)), // working 20..60
  ...[0, 1, 2, 3, 4].map((k) => typedRun(`ref-${k}`, "refactor", 5 + k, 300 + 10 * k, 120)), // 300..340
  ...[0, 1].map((k) => typedRun(`spk-${k}`, "spike", 10 + k, 100 + 10 * k, 30)),
];
const ago = (min) => new Date(NOW.getTime() - min * 60_000).toISOString();
const TYPED = {
  events: [
    ...typedRuns.flatMap((r) => r.events),
    ev(ago(130), "workspace.create", "open-bug", {
      duration_ms: 1,
      result: "ok",
      work_type: "bugfix",
    }),
  ],
  open: [
    card({ workspace: "open-bug", lifecycle: "working", firstTurn: ago(120) }), // typed by its create line
    card({ workspace: "open-spk", lifecycle: "working", firstTurn: ago(200), workType: "spike" }),
    card({
      workspace: "open-ref",
      lifecycle: "working",
      firstTurn: ago(200),
      workType: "refactor",
    }),
  ],
  usages: typedRuns.map((r) => r.usage),
};
const p = (r, column) => {
  const c = r.board.find((b) => b.column === column);
  return [c.p50Minutes, c.p90Minutes, c.count];
};

test("filtering by work type gives each type's own percentiles (SW-1212)", () => {
  const all = flowMetrics(TYPED, "7d", NOW);
  const bug = flowMetrics(TYPED, "7d", NOW, undefined, "bugfix");
  const ref = flowMetrics(TYPED, "7d", NOW, undefined, "refactor");
  assert.equal(all.workType, null);
  assert.equal(bug.workType, "bugfix");
  assert.deepEqual(p(all, "working"), [100, 330, 12]);
  assert.deepEqual(p(bug, "working"), [40, 60, 5]);
  assert.deepEqual(p(ref, "working"), [320, 340, 5]);
  assert.deepEqual(
    [bug.cycle, ref.cycle],
    [
      { p50Minutes: 55, p90Minutes: 75 },
      { p50Minutes: 445, p90Minutes: 465 },
    ],
  );
  assert.deepEqual(
    bug.tickets.map((t) => t.workspace),
    ["bug-0", "bug-1", "bug-2", "bug-3", "bug-4"],
  );
  assert.deepEqual(
    bug.board[0].cards.map((c) => c.workspace),
    ["open-bug"],
    "a filtered board holds only its type's cards",
  );
});

test("a card is red against its own type's p90, the pooled one below the minimum (SW-1212)", () => {
  for (const r of [
    flowMetrics(TYPED, "7d", NOW),
    flowMetrics(TYPED, "7d", NOW, undefined, "bugfix"),
  ]) {
    const bug = r.board[0].cards.find((c) => c.workspace === "open-bug");
    // 120 min: past bugfix's 60, under the pooled 330.
    assert.deepEqual([bug.workType, bug.overP90, bug.p90Pooled], ["bugfix", true, false]);
  }
  const cards = Object.fromEntries(
    flowMetrics(TYPED, "7d", NOW).board[0].cards.map((c) => [c.workspace, c]),
  );
  // Two spike runs: under the minimum, so its 200 min reads against the pooled 330.
  assert.deepEqual([cards["open-spk"].overP90, cards["open-spk"].p90Pooled], [false, true]);
  assert.deepEqual([cards["open-ref"].overP90, cards["open-ref"].p90Pooled], [false, false]);
});

test("byWorkType holds every flow metric per type, from all runs whatever the filter (SW-1212)", () => {
  const r = flowMetrics(TYPED, "7d", NOW, undefined, "refactor");
  assert.deepEqual(Object.keys(r.byWorkType), ["bugfix", "refactor", "spike"]);
  const bug = r.byWorkType["bugfix"];
  assert.deepEqual(
    bug.columns.map((c) => [c.column, c.p50Minutes, c.p90Minutes, c.count]),
    [
      ["working", 40, 60, 5],
      ["ready", 5, 5, 5],
      ["pr-open", 10, 10, 5],
      ["awaiting-release", null, null, 0],
    ],
  );
  assert.equal(bug.sumOfMediansMinutes, 55);
  assert.deepEqual([bug.runs, bug.fewRuns], [5, false]);
  assert.deepEqual([r.byWorkType["spike"].runs, r.byWorkType["spike"].fewRuns], [2, true]);
  assert.deepEqual(bug.cycle, { p50Minutes: 55, p90Minutes: 75 });
  assert.deepEqual(bug.lead, { p50Minutes: 55, p90Minutes: 75 });
  assert.deepEqual(bug.waits, { ...zero, pr: 5 * 10 * 60 }); // five PRs open 10 min each
  assert.equal(bug.usage.workspaces, 5);
  assert.equal(bug.usage.estUsd, 5);
});

test("a run's work type is its latest: rebuild cache, then create/init lines, then its open yml (SW-1212)", () => {
  const typeOf = (input) =>
    flowMetrics({ events: [], open: [], usages: [], ...input }, "7d", NOW).tickets[0]?.workType;
  const base = typedRun("w", "bugfix", 0, 30, 10);
  const merged = base.events.filter((e) => e.event !== "workspace.create");
  const cached = { ...base.usage, work_type: "feature" };
  assert.equal(typeOf({ events: merged, usages: [base.usage] }), "unknown");
  assert.equal(typeOf({ events: merged, usages: [cached] }), "feature");
  const create = ev("2026-11-18T00:00:00Z", "workspace.create", "w", { work_type: "bugfix" });
  const init = ev("2026-11-18T00:10:00Z", "workspace.init", "w", { work_type: "refactor" });
  assert.equal(typeOf({ events: [...merged, create], usages: [cached] }), "bugfix");
  assert.equal(typeOf({ events: [init, ...merged, create], usages: [cached] }), "refactor");
  const card0 = flowMetrics(
    {
      events: [create, init],
      open: [card({ workspace: "w", lifecycle: "working", workType: "spike" })],
      usages: [],
    },
    "7d",
    NOW,
  ).board[0].cards[0];
  assert.equal(card0.workType, "spike");
});
