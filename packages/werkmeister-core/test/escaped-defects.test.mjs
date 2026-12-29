// SW-1348: `metrics rebuild` logs a bug linked to a ticket after it shipped, once, from a local fake Jira;
// the trends count them per week and version from the log alone.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, test } from "node:test";

/** Each request's URL, and what the next ones answer. */
const calls = [];
let status = 200;
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://fake");
  calls.push(url);
  // Two pages, so the reader must follow nextPageToken.
  const second = url.searchParams.get("nextPageToken") === "p2";
  const half = Math.ceil(BUGS.length / 2);
  res.writeHead(status, { "content-type": "application/json" }).end(
    JSON.stringify({
      issues: second ? BUGS.slice(half) : BUGS.slice(0, half),
      ...(!second && { nextPageToken: "p2" }),
    }),
  );
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
after(() => server.close());
const site = `http://127.0.0.1:${server.address().port}`;
process.env.JIRA_BASE_URL = site;
process.env.JIRA_EMAIL = "fixture@example.invalid";
process.env.JIRA_API_TOKEN = "fixture";

const { sandboxHome } = await import("../dist/config.js");
const { writeFakes } = await import("../dist/fixture_fakes.js");
const { rebuildMetrics } = await import("../dist/metrics_rebuild.js");
const { metricsTrends, readMetricsEvents, trendSeries } = await import("../dist/metrics_report.js");
const { collectingReporter, withReporter } = await import("../dist/reporter.js");
const { withSandboxHome } = await import("./fixtures.mjs");

beforeEach(() => {
  calls.length = 0;
  status = 200;
});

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

const RELATES = { inward: "relates to", outward: "relates to" };
const CAUSES = { inward: "is caused by", outward: "causes" };
const BLOCKS = { inward: "is blocked by", outward: "blocks" };
const day = (d) => `2026-11-${d}T10:00:00.000+0000`;
/** A bug whose links are `[type, side, key, linkedAt]`; no *linkedAt*: the changelog doesn't have it. */
const bug = (key, created, ...links) => ({
  key,
  fields: {
    created,
    issuelinks: links.map(([type, side, to]) => ({ type, [side]: { key: to } })),
  },
  changelog: {
    histories: links.flatMap(([, , to, at]) =>
      at ? [{ created: at, items: [{ field: "status" }, { field: "Link", to }] }] : [],
    ),
  },
});
// SW-1 and its group member SW-2 released on the 10th; SW-3, with no release tag, merged on the 12th.
const BUGS = [
  bug("SW-50", day("05"), [RELATES, "outwardIssue", "SW-1", day("11")]),
  bug("SW-51", day("05"), [RELATES, "inwardIssue", "SW-1", day("09")]), // before the ship
  bug("SW-52", day("13"), [CAUSES, "inwardIssue", "SW-2"]), // linked as it was created
  bug("SW-53", day("13"), [CAUSES, "outwardIssue", "SW-1", day("13")]), // the bug causes SW-1
  bug("SW-54", day("13"), [BLOCKS, "inwardIssue", "SW-1", day("13")]),
  bug("SW-55", day("13"), [RELATES, "outwardIssue", "SW-99", day("13")]), // never shipped
  bug("SW-57", day("13"), [RELATES, "outwardIssue", "SW-4", day("13")]), // merged, then abandoned
  bug(
    "SW-56",
    day("13"),
    [RELATES, "outwardIssue", "SW-1", day("15")],
    [RELATES, "outwardIssue", "SW-3", day("14")],
  ),
];

const SW = `projects:\n  sw:\n    tracker: { id: jira, site: "${site}", email: fixture@example.invalid, project: SW }\n`;
const CONFIG = {
  config: `paths:\n  repos_root: ~/repos\n  workspaces_root: ~/ws\n${SW}`,
};

/** Two closed, shipped record branches in the workspace repo, their ships in the log, and a fake gh. */
function seed({ ships = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "defects-"));
  const work = path.join(root, "work");
  fs.mkdirSync(path.join(work, ".werkmeister"), { recursive: true });
  const git = (cwd, ...a) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...a], { cwd });
  git(work, "init", "-q", "-b", "main");
  const commit = (files) => {
    for (const [rel, body] of Object.entries(files)) fs.writeFileSync(path.join(work, rel), body);
    git(work, "add", "-A");
    git(work, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "x");
  };
  commit({ "README.md": "x\n" });
  const branch = (name, yml, usage) => {
    git(work, "checkout", "-q", "-b", `me/${name}`, "main");
    fs.mkdirSync(path.join(work, ".werkmeister"), { recursive: true });
    commit({
      ".werkmeister/workspace.yml": yml,
      "usage.json": JSON.stringify({
        schema: 1,
        workspace: name,
        outcome: "shipped",
        closedAt: day("12"),
        ...usage,
      }),
    });
  };
  branch("ws-a", "run_id: run-a\nproject: sw\nissue_id: SW-1\ngroup: [SW-2]\n", { ticket: "SW-1" });
  branch("ws-b", "issue_id: SW-3\n", { ticket: "SW-3" }); // from before run ids and projects
  branch("ws-c", "issue_id: SW-4\n", { ticket: "SW-4", outcome: "abandoned" }); // merged, never shipped
  git(work, "checkout", "-q", "main");
  for (const dir of ["repos", "ws"]) fs.mkdirSync(path.join(os.homedir(), dir));
  const checkout = path.join(os.homedir(), "repos", "sandbox-workspace");
  git(root, "clone", "-q", "--bare", work, "origin.git");
  git(root, "clone", "-q", path.join(root, "origin.git"), checkout);
  const pr = (n) => `https://github.com/o/app/pull/${n}`;
  const a = { workspace: "ws-a", ticket: "SW-1", pr: pr(1), run_id: "run-a" };
  const lines = [
    { at: "2026-11-08T10:00:00.000Z", event: "pr.merged", ...a },
    { at: "2026-11-10T10:00:00.000Z", event: "release", ...a, tag: "v1" },
    {
      at: "2026-11-12T10:00:00.000Z",
      event: "pr.merged",
      workspace: "ws-b",
      ticket: "SW-3",
      pr: pr(3),
    },
    {
      at: "2026-11-10T10:00:00.000Z",
      event: "pr.merged",
      workspace: "ws-c",
      ticket: "SW-4",
      pr: pr(4),
    },
  ];
  fs.mkdirSync(path.join(sandboxHome(), "metrics"), { recursive: true });
  if (ships)
    fs.writeFileSync(
      path.join(sandboxHome(), "metrics", "events-2026-11.jsonl"),
      lines.map((l) => `${JSON.stringify({ v: 1, ...l })}\n`).join(""),
    );
  return { root, gh: writeFakes(path.join(root, "fakes")).gh };
}

const inSeed = (opts, fn) =>
  withSandboxHome(async () => {
    const { root, gh } = seed(opts);
    const prev = process.env.WERKMEISTER_GH_BIN;
    process.env.WERKMEISTER_GH_BIN = gh;
    try {
      await fn();
    } finally {
      if (prev === undefined) delete process.env.WERKMEISTER_GH_BIN;
      else process.env.WERKMEISTER_GH_BIN = prev;
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, CONFIG);

const defects = () =>
  readMetricsEvents()
    .filter((e) => e.event === "defect.escaped")
    .sort((x, y) => x.bug.localeCompare(y.bug));

test("rebuild logs each bug linked to a ticket after it shipped, once", () =>
  inSeed({}, async () => {
    const { added } = await rebuildMetrics();
    assert.equal(added["defect.escaped"], 3);
    for (const e of defects()) assert.ok(validate(e), JSON.stringify(validate.errors));
    assert.deepEqual(
      defects().map((e) => [e.bug, e.ticket, e.workspace, e.run_id, e.at]),
      [
        ["SW-50", "SW-1", "ws-a", "run-a", "2026-11-11T10:00:00.000Z"],
        ["SW-52", "SW-2", "ws-a", "run-a", "2026-11-13T10:00:00.000Z"],
        // Its first link, to the ticket that shipped at its merge.
        ["SW-56", "SW-3", "ws-b", undefined, "2026-11-14T10:00:00.000Z"],
      ],
    );
    assert.equal(calls.length, 2, "one search, two pages, for both runs");
    assert.equal(calls[0].searchParams.get("expand"), "changelog");
    assert.equal(
      calls[0].searchParams.get("jql"),
      "project = SW AND (issuetype = Bug OR labels = bug)",
    );
    assert.equal((await rebuildMetrics()).total, 0);
    assert.equal(defects().length, 3);
  }));

test("a tracker that refuses warns and logs no defect; the rest of the rebuild is kept", () =>
  inSeed({}, async () => {
    status = 401;
    const reporter = collectingReporter();
    const r = await withReporter(reporter, () => rebuildMetrics());
    assert.equal(r.usages, 3);
    assert.deepEqual(defects(), []);
    assert.match(reporter.text(), /escaped defects of sw: .*401/);
  }));

test("nothing shipped, no tracker call", () =>
  inSeed({ ships: false }, async () => {
    await rebuildMetrics();
    assert.deepEqual(calls, []);
  }));

const NOW = new Date("2026-11-20T12:00:00.000Z");
const usage = (workspace, version) => ({
  schema: 1,
  workspace,
  ticket: null,
  outcome: "shipped",
  werkmeister: { version, commit: null },
  firstTurn: "2026-11-02T08:00:00Z",
  closedAt: "2026-11-04T08:00:00Z",
  turns: 1,
});
const escaped = (at, workspace, bug) => ({
  v: 1,
  at,
  event: "defect.escaped",
  workspace,
  ticket: "SW-1",
  bug,
});

test("trends count escaped defects per week and per the shipping run's version", () => {
  const { rows } = trendSeries(
    {
      events: [
        escaped("2026-11-10T10:00:00Z", "ws-1", "SW-50"),
        escaped("2026-11-11T10:00:00Z", "ws-2", "SW-51"),
        escaped("2026-11-12T10:00:00Z", "ws-1", "SW-50"), // another machine's line for the same bug
        escaped("2026-11-17T10:00:00Z", "ws-2", "SW-52"),
      ],
      open: [],
      usages: [usage("ws-1", "1.4.0"), usage("ws-2", "1.5.0")],
    },
    "30d",
    "week",
    NOW,
  );
  const last = rows.slice(-3);
  assert.deepEqual(
    last.map((r) => [r.bucket, r.escapedDefects]),
    [
      ["2026-11-02", 0],
      ["2026-11-09", 2],
      ["2026-11-16", 1],
    ],
  );
  const by = (r) =>
    Object.fromEntries(Object.entries(r.byVersion).map(([v, s]) => [v, s.escapedDefects]));
  assert.deepEqual(by(last[1]), { "1.4.0": 1, "1.5.0": 1 });
  assert.deepEqual(by(last[2]), { "1.4.0": 0, "1.5.0": 1 });
});

test("metricsTrends reads the log and calls no tracker", () =>
  inSeed({}, async () => {
    await rebuildMetrics();
    calls.length = 0;
    const { rows } = await metricsTrends({ range: "all" });
    assert.equal(
      rows.reduce((n, r) => n + r.escapedDefects, 0),
      3,
    );
    assert.deepEqual(calls, []);
  }));
