// SW-1031: a pushed PR change is on its card and in the strip's counts, and PRs are polled only
// while no events arrive.
import assert from "node:assert/strict";
import { test } from "node:test";
import { prNeeds } from "../../werkmeister-core/dist/workspace_state.js";
import { buildTree, stripOf } from "../out/build-tree.js";
import { renderCards } from "../out/cards.js";
import { LivePrs } from "../out/pr_live.js";
import { followEvents } from "../out/watch_events.js";
import { snapshot } from "../scripts/snapshot-fixture.mjs";

const status = snapshot("busy").statuses.find((s) => s.workspaceState?.needs.length === 0);
const statuses = ["one", "two"].map((name) => ({ ...status, name }));
const pr = (over = {}) => ({
  repo: "app",
  branch: "b",
  url: "https://github.com/o/app/pull/1",
  state: "OPEN",
  title: "t",
  labels: [],
  ci: "pass",
  failingChecks: 0,
  mergeable: "MERGEABLE",
  ...over,
});
const row = (name, over) => ({ name, repos: [pr(over)], ...prNeeds([pr(over)]) });
const event = (name, over) => {
  const { name: _, ...value } = row(name, over);
  return { channel: `workspace:/${name}`, type: "workspace/prs", value };
};
const receiving = (value) => ({ channel: "daemon:/", type: "github/receiving", value });

/** The cards and the strip's chips, as the view draws them from *live*. */
function draw(live) {
  const each = (f) => new Map([...live.all].map(([n, w]) => [n, f(w)]));
  const extra = {
    prs: each((w) => w.repos),
    prNeeds: each((w) => ({ prNeeds: w.needs, phaseDetail: w.phaseDetail })),
  };
  const list = statuses.map((s) => ({
    name: s.name,
    path: `/ws/${s.name}`,
    issueId: null,
    issueUrl: null,
    labels: [],
  }));
  const nodes = buildTree(list, statuses, null, [], extra);
  return {
    one: renderCards([nodes.find((n) => n.id === "one")]),
    two: renderCards([nodes.find((n) => n.id === "two")]),
    chips: stripOf(nodes, statuses, extra).chips.map((c) => c.text),
  };
}

test("each pushed change is on its own card, and the strip counts it", async () => {
  const live = new LivePrs();
  await live.read(async () => [row("one"), row("two")]);
  const before = draw(live);
  for (const [what, over, chip] of [
    ["merge", { state: "MERGED" }],
    ["failed check", { ci: "fail", failingChecks: 2 }, /CI failed/],
    ["conflict", { mergeable: "CONFLICTING" }, /conflicts/],
    ["review", { review: "CHANGES_REQUESTED" }, /need/],
  ]) {
    assert.equal(live.apply(event("one", over)), true);
    const after = draw(live);
    assert.notEqual(after.one, before.one, what);
    assert.equal(after.two, before.two, what);
    if (chip) {
      assert.ok(!before.chips.some((c) => chip.test(c)), what);
      assert.ok(
        after.chips.some((c) => chip.test(c)),
        `${what}: ${after.chips}`,
      );
    }
  }
  live.apply(event("one"));
  assert.deepEqual(draw(live), before);
});

test("a read that began before an event does not undo it; a later one does", async () => {
  const live = new LivePrs();
  let land;
  const slow = live.read(() => new Promise((r) => (land = r)));
  assert.equal(live.reading, true);
  assert.equal(live.apply(event("one", { state: "MERGED" })), false, "no list to put it in yet");
  land([row("one"), row("two")]);
  await slow;
  assert.equal(live.reading, false);
  assert.equal(live.all.get("one").repos[0].state, "MERGED");
  await live.read(async () => [row("one"), row("two")]);
  assert.equal(live.all.get("one").repos[0].state, "OPEN");
  await live.read(async () => {
    throw new Error("gh");
  });
  assert.equal(live.all, null);
});

test("a PR that could not be read keeps what its card had; the workspace's other PRs still move", async () => {
  const live = new LivePrs();
  const two = (app, lib) => {
    const repos = [pr(app), pr({ repo: "lib", ...lib })];
    return { name: "one", repos, ...prNeeds(repos) };
  };
  const failed = { state: null, url: null, unread: true };
  const now = () => {
    const w = live.all.get("one");
    return [w.repos.map((r) => r.state), w.needs.map((n) => n.id)];
  };
  await live.read(async () => [two({}, failed)]);
  assert.deepEqual(now(), [["OPEN", null], []], "nothing older to keep");
  await live.read(async () => [two({}, { mergeable: "CONFLICTING" })]);
  await live.read(async () => [two({ state: "MERGED" }, failed)]);
  assert.deepEqual(now(), [["MERGED", "OPEN"], ["conflict:lib"]], "a full read");
  const { name: _, ...value } = two({ ci: "fail" }, failed);
  live.apply({ channel: "workspace:/one", type: "workspace/prs", value });
  assert.deepEqual(now()[0], ["OPEN", "OPEN"], "an event");
  assert.deepEqual(now()[1].sort(), ["ci-failed:app", "conflict:lib"]);
  await live.read(async () => [two({}, { ...failed, branch: "other" })]);
  assert.deepEqual(now()[0], ["OPEN", null], "another branch's PR is not this one's");
});

test("an event gh could not read does not hide a full read's newer state", async () => {
  const live = new LivePrs();
  await live.read(async () => [row("one")]);
  let land;
  const slow = live.read(() => new Promise((r) => (land = r)));
  live.apply(event("one", { state: null, url: null, unread: true }));
  land([row("one", { state: "MERGED" })]);
  await slow;
  assert.equal(live.all.get("one").repos[0].state, "MERGED");
});

test("an event gh could not read does not hide the event before it", async () => {
  const live = new LivePrs();
  await live.read(async () => [row("one")]);
  let land;
  const slow = live.read(() => new Promise((r) => (land = r)));
  live.apply(event("one", { state: "MERGED" }));
  live.apply(event("one", { state: null, url: null, unread: true }));
  land([row("one")]);
  await slow;
  assert.equal(live.all.get("one").repos[0].state, "MERGED");
});

test("what gh could not read is read again until it can, while events arrive", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const live = new LivePrs();
  live.connect([receiving(true)]);
  let again = 0;
  const after = async (get) => {
    await live.read(get);
    live.retry(() => (again += 1), 120_000);
    live.retry(() => (again += 1), 120_000);
    t.mock.timers.tick(120_000);
    return again;
  };
  const failed = async () => [row("one", { state: null, url: null, unread: true })];
  assert.equal(await after(failed), 1, "a first read: one retry, however often asked");
  assert.equal(await after(async () => [row("one")]), 1, "read: no more");
  assert.equal(await after(failed), 2, "the card keeps an older state, still to be read");
  assert.equal(live.all.get("one").repos[0].state, "OPEN");
  const none = async () => {
    throw new Error("no folder");
  };
  assert.equal(await after(none), 3, "the whole read failed");
  live.connect([receiving(false)]);
  assert.equal(await after(failed), 3, "the 2 minute poll does it");
});

test("PRs are polled every 2 minutes only while the stream is down or no events arrive", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const live = new LivePrs();
  let polls = 0;
  let on;
  let drop;
  const open = (handlers) => {
    on = handlers;
    return { stop() {}, done: new Promise((r) => (drop = r)) };
  };
  const view = { visible: true, onDidChangeVisibility: () => ({ dispose() {} }) };
  const stop = followEvents(
    view,
    open,
    [
      {
        snapshot: (e) => live.connect(e),
        action: (e) => void live.apply(e),
        fallback: { poll: () => (polls += 1), everyMs: 120_000, alsoWhile: () => !live.receiving },
      },
    ],
    5000,
  );
  const after = (ms) => {
    polls = 0;
    t.mock.timers.tick(ms);
    return polls;
  };
  on.snapshot([receiving(false)]);
  assert.equal(after(240_000), 2, "no ingest");
  on.action(receiving(true));
  assert.equal(after(240_000), 0, "events arrive");
  on.action(receiving(false));
  assert.equal(after(120_000), 1, "ingest failed");
  drop();
  await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(5000);
  on.snapshot([receiving(true)]);
  assert.equal(after(240_000), 0, "back");
  stop();
});
