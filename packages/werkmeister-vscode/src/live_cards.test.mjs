// SW-1612: an event moves its own card and no other, and the poll runs only while the stream is down.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildTree, stripOf } from "../out/build-tree.js";
import { renderCards } from "../out/cards.js";
import { applyEvent, fromPoll, fromSnapshot, treeInputs } from "../out/live_cards.js";
import { followEvents } from "../out/watch_events.js";
import { snapshot } from "../scripts/snapshot-fixture.mjs";

const busy = snapshot("busy");
const now = busy.now ?? new Date();
const value = (status, over = {}) => ({
  status,
  lifecycle: { state: "working", prs: [] },
  outputs: [],
  ...over,
});
const event = (name, v) => ({ channel: `workspace:/${name}`, type: "workspace/status", value: v });
const START = [
  ...busy.statuses.map((s) => event(s.name, value(s))),
  { channel: "daemon:/", type: "infra/status", value: busy.infra },
];
const NAME = busy.statuses[0].name;

/** Each workspace's card HTML, by name, as the view draws it. */
function cards(live) {
  const { statuses, extra } = treeInputs(live);
  const list = statuses.map((s) => ({
    name: s.name,
    path: `/ws/${s.name}`,
    issueId: null,
    issueUrl: null,
    labels: [],
  }));
  const nodes = buildTree(list, statuses, null, [], { ...extra, now });
  return new Map(nodes.map((n) => [n.id, renderCards([n], { now: +now })]));
}

const status = busy.statuses[0];
const agent = (id, needs = []) => ({
  ...status,
  workspaceState: {
    ...status.workspaceState,
    agent: { id, since: null },
    needs,
  },
});
const CHANGES = {
  "a container start": value({ ...status, state: "up", running: 1, total: 1 }),
  "a container stop": value({ ...status, state: "stopped", running: 0, total: 1 }),
  "a stage's new output": value(status, {
    outputs: [{ stage: "02_spec", file: "brand-new.md", proposed: true }],
  }),
  "a prompt": value(agent("working")),
  "a permission request": value(
    agent("needs-you", [
      {
        id: "permission:s",
        kind: "permission",
        what: "Allow a brand new command?",
        since: null,
        action: "Answer it",
        source: "session",
      },
    ]),
  ),
};

test("each change redraws its own card only", () => {
  // From a state none of the changes equals, so each has something to show.
  const start = applyEvent(
    fromSnapshot(START),
    event(NAME, value({ ...agent("idle"), state: "partial", running: 1, total: 2 })),
  );
  const before = cards(start);
  assert.ok(before.size > 5);
  for (const [what, v] of Object.entries(CHANGES)) {
    const after = cards(applyEvent(start, event(NAME, v)));
    assert.notEqual(after.get(NAME), before.get(NAME), what);
    for (const [name, html] of before) if (name !== NAME) assert.equal(after.get(name), html, what);
  }
});

test("a removed workspace goes, infra and an error land, another feature's event changes nothing", () => {
  const live = fromSnapshot(START);
  assert.equal(applyEvent(live, event(NAME, null)).workspaces.has(NAME), false);
  assert.deepEqual(live.infra, busy.infra);
  const failed = applyEvent(live, {
    channel: "daemon:/",
    type: "status/error",
    value: { message: "Can't reach the Docker engine", code: "DOCKER_UNREACHABLE" },
  });
  assert.equal(failed.error.code, "DOCKER_UNREACHABLE");
  assert.equal(
    applyEvent(failed, { channel: "daemon:/", type: "status/error", value: null }).error,
    undefined,
  );
  assert.equal(applyEvent(live, { ...event(NAME, {}), type: "workspace/other" }), live);
});

test("a poll gives the same cards and strip as the stream", async () => {
  const polled = await fromPoll({ statuses: busy.statuses, infra: busy.infra }, async () => ({
    lifecycle: { state: "working", prs: [] },
    outputs: [],
  }));
  const streamed = fromSnapshot(START);
  assert.deepEqual([...cards(polled)], [...cards(streamed)]);
  const strip = (live) => {
    const { statuses, extra } = treeInputs(live);
    return stripOf(
      statuses.map((s) => ({ kind: "workspace", id: s.name })),
      statuses,
      { ...extra, now },
    );
  };
  assert.deepEqual(strip(polled), strip(streamed));
});

test("daemon restart: notice and poll, then a snapshot, then the stream alone", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const view = { visible: true, onDidChangeVisibility: () => ({ dispose() {} }) };
  const connections = [];
  const open = (on) => {
    let drop;
    const c = { on, done: new Promise((r) => (drop = r)), stop: () => drop() };
    connections.push({ ...c, drop: () => drop() });
    return c;
  };
  const log = [];
  let live;
  const follower = {
    snapshot: (e) => {
      live = fromSnapshot(e);
      log.push("snapshot");
    },
    action: (e) => {
      live = applyEvent(live, e);
      log.push("event");
    },
    state: (up) => log.push(up ? "live" : "down"),
    fallback: { poll: () => log.push("poll"), everyMs: 15_000 },
  };
  const stop = followEvents(view, open, [follower], 5000);
  connections[0].on.snapshot(START);
  t.mock.timers.tick(60_000);
  assert.deepEqual(log.splice(0), ["poll", "snapshot", "live"], "one first read, then no poll");
  connections[0].drop();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(log.splice(0), ["down", "poll"]);
  t.mock.timers.tick(5000);
  connections[1].on.snapshot(START.slice(1));
  assert.equal(live.workspaces.has(NAME), false, "the snapshot replaces what was there");
  connections[1].on.action(event(NAME, CHANGES["a prompt"]));
  assert.equal(live.workspaces.get(NAME).status.workspaceState.agent.id, "working");
  t.mock.timers.tick(60_000);
  assert.deepEqual(log, ["snapshot", "live", "event"]);
  stop();
});
