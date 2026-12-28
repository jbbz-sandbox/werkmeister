// SW-1031: a GitHub event off a fake EventSource reaches the event stream while a pr watch pass is
// still running, and a burst of them costs one read.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { createEventHub } from "./dist/event_hub.js";
import { startGithubIngest } from "./dist/github_ingest.js";
import { createPrEvents } from "./dist/pr_events.js";

const pr = (over = {}) => ({ repo: "app", state: "OPEN", mergeable: "MERGEABLE", ...over });
const settle = async () => {
  for (let i = 0; i < 10; i++) await turn();
};

/** The daemon's wiring: source → ingest → PR events → hub → one connected client. */
async function daemon(t, { connected = true } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const d = { prs: [pr()], reads: [], got: [], logs: [] };
  const hub = createEventHub();
  const prEvents = createPrEvents(hub, {
    log: (m) => d.logs.push(m),
    read: async ({ repo }) => {
      d.reads.push(repo);
      if (d.prs instanceof Error) throw d.prs;
      return [{ name: "ws-1", repos: await d.prs, needs: [], phaseDetail: null }];
    },
  });
  let deliver;
  let n = 0;
  const loop = startGithubIngest(
    { receive: () => new Promise((resolve) => (deliver = resolve)) },
    {
      // A pass that never ends: an auto-fix session's whole turn.
      watch: () => new Promise(() => {}),
      track: (work) => work(),
      log: () => {},
      ...prEvents,
    },
  );
  t.after(() => loop.stop());
  d.send = async (event, action, repo = "o/app") => {
    deliver([
      { body: JSON.stringify({ delivery: `d${++n}`, event, action, repo }), ack: async () => {} },
    ]);
    await settle();
    t.mock.timers.tick(0);
    await settle();
  };
  if (connected) {
    d.leave = hub.subscribe({
      snapshot: (events) => d.got.push(...events),
      action: (e) => d.got.push(e),
    });
    await settle();
  }
  d.sent = () =>
    d.got.splice(0).flatMap((e) => (e.type === "workspace/prs" ? [[e.channel, e.value]] : []));
  d.hub = hub;
  return d;
}

test("each kind of change is on the workspace's channel, a pass still running", async (t) => {
  const d = await daemon(t);
  const changes = {
    merge: ["pull_request", "closed", { state: "MERGED" }],
    "failed check": ["check_run", "completed", { ci: "failure", failingChecks: 1 }],
    review: ["pull_request_review", "submitted", { review: "CHANGES_REQUESTED" }],
    conflict: ["pull_request", "synchronize", { mergeable: "CONFLICTING" }],
    "queue change": ["pull_request", "enqueued", { queuePosition: 2 }],
  };
  for (const [what, [event, action, over]] of Object.entries(changes)) {
    d.sent();
    d.prs = [pr(over)];
    await d.send(event, action);
    assert.deepEqual(
      d.sent(),
      [["workspace:/ws-1", { repos: d.prs, needs: [], phaseDetail: null }]],
      what,
    );
    t.mock.timers.tick(10_000);
  }
});

test("a burst reads at once, then once more 10 s later; another repo does not wait", async (t) => {
  const d = await daemon(t);
  for (let i = 0; i < 20; i++) await d.send("check_run", "completed");
  assert.deepEqual(d.reads, ["o/app"]);
  await d.send("check_run", "completed", "o/other");
  assert.deepEqual(d.reads, ["o/app", "o/other"]);
  t.mock.timers.tick(9_999);
  await settle();
  assert.equal(d.reads.length, 2);
  t.mock.timers.tick(1);
  await settle();
  assert.deepEqual(d.reads, ["o/app", "o/other", "o/app"]);
  t.mock.timers.tick(60_000);
  await settle();
  assert.equal(d.reads.length, 3, "quiet after the burst");
});

test("UNKNOWN mergeability is looked at once more, not for ever", async (t) => {
  const d = await daemon(t);
  d.prs = [pr({ mergeable: "UNKNOWN" })];
  await d.send("pull_request", "synchronize");
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(10_000);
    await settle();
  }
  assert.equal(d.reads.length, 2);
});

test("a push just before the second look, or during a read, gets a second look of its own", async (t) => {
  const d = await daemon(t);
  d.prs = [pr({ mergeable: "UNKNOWN" })];
  await d.send("pull_request", "synchronize");
  t.mock.timers.tick(9_900);
  await d.send("pull_request", "synchronize");
  t.mock.timers.tick(100);
  await settle();
  assert.equal(d.reads.length, 2, "both share this read");
  let land;
  d.prs = new Promise((r) => (land = r));
  t.mock.timers.tick(10_000);
  await settle();
  assert.equal(d.reads.length, 3, "the push's own second look");
  await d.send("pull_request", "synchronize");
  land([pr({ mergeable: "UNKNOWN" })]);
  await settle();
  d.prs = [pr({ mergeable: "UNKNOWN" })];
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(10_000);
    await settle();
  }
  assert.equal(d.reads.length, 5, "a read and a second look for the push during it, then quiet");
});

test("a PR gh could not read is sent as unread, beside the ones it could, and read once more", async (t) => {
  const d = await daemon(t);
  d.prs = [pr({ state: "MERGED" }), pr({ repo: "lib", state: null, unread: true })];
  await d.send("check_run", "completed");
  assert.deepEqual(
    d.sent().map(([, v]) => v.repos),
    [d.prs],
  );
  assert.match(d.logs[0], /could not read the PRs of ws-1/);
  d.prs = [pr({ ci: "fail" })];
  t.mock.timers.tick(10_000);
  await settle();
  assert.deepEqual(
    d.sent().map(([, v]) => v.repos),
    [d.prs],
  );
  assert.equal(d.reads.length, 2);
});

test("a failed read is logged and the next event reads again", async (t) => {
  const d = await daemon(t);
  d.prs = new Error("no folder");
  await d.send("pull_request", "closed");
  assert.match(d.logs[0], /could not read the PRs of o\/app: no folder/);
  d.prs = [pr()];
  await d.send("pull_request", "closed");
  t.mock.timers.tick(10_000);
  await settle();
  assert.equal(d.sent().length, 1);
});

test("nobody connected: no read. A snapshot says whether events arrive, never an old PR", async (t) => {
  const d = await daemon(t, { connected: false });
  await d.send("pull_request", "closed");
  assert.deepEqual(d.reads, []);
  const snapshots = [];
  const connect = async () => {
    const leave = d.hub.subscribe({ snapshot: (e) => snapshots.push(e), action: () => {} });
    await settle();
    return leave;
  };
  const leave = await connect();
  await d.send("pull_request", "closed");
  assert.equal(d.reads.length, 1);
  await connect();
  leave();
  for (const s of snapshots)
    assert.deepEqual(s, [{ channel: "daemon:/", type: "github/receiving", value: true }]);
  assert.equal(snapshots.length, 2);
});
