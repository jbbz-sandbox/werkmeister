import assert from "node:assert/strict";
import { test } from "node:test";
import { renderCards } from "../out/cards.js";
import { followEvents } from "../out/watch_events.js";

test("a notice is one escaped dim line; none draws nothing", () => {
  assert.equal(
    renderCards([], { notices: ["Live <off>"] }),
    `<div class="notice dim">Live &#60;off&#62;</div>`,
  );
  assert.equal(renderCards([]), "");
});

function fakeView(visible = true) {
  const listeners = new Set();
  return {
    visible,
    onDidChangeVisibility(listener) {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    setVisible(next) {
      this.visible = next;
      for (const l of listeners) l({ visible: next });
    },
  };
}

/** A stand-in daemon: each `open` is one connection the test drives. */
function fakeDaemon() {
  const connections = [];
  return {
    connections,
    open(on) {
      let end;
      const c = { on, stopped: false };
      c.done = new Promise((resolve, reject) => {
        end = { resolve, reject };
      });
      c.drop = () => end.resolve();
      c.refuse = () => end.reject(new Error("ECONNREFUSED"));
      c.stop = () => {
        c.stopped = true;
        end.resolve();
      };
      connections.push(c);
      return c;
    },
  };
}

const settle = () => new Promise((r) => setImmediate(r));

function follow(view, daemon) {
  const log = [];
  const stop = followEvents(
    view,
    daemon.open,
    [
      { snapshot: (e) => log.push(["snapshot", ...e]), state: (up) => log.push(["state", up]) },
      { action: (e) => log.push(["action", e]) },
    ],
    5000,
  );
  return { log, stop };
}

test("a dropped stream reconnects after the pause and loads a snapshot before following on", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const daemon = fakeDaemon();
  const { log } = follow(fakeView(), daemon);
  daemon.connections[0].on.snapshot(["one"]);
  daemon.connections[0].on.action("a");
  daemon.connections[0].drop();
  await settle();
  t.mock.timers.tick(4999);
  assert.equal(daemon.connections.length, 1);
  t.mock.timers.tick(1);
  daemon.connections[1].on.snapshot(["two"]);
  daemon.connections[1].on.action("b");
  assert.deepEqual(log, [
    ["snapshot", "one"],
    ["state", true],
    ["action", "a"],
    ["state", false],
    ["snapshot", "two"],
    ["state", true],
    ["action", "b"],
  ]);
});

test("a refused stream says so once and keeps trying", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const daemon = fakeDaemon();
  const { log } = follow(fakeView(), daemon);
  for (let i = 0; i < 3; i++) {
    daemon.connections[i].refuse();
    await settle();
    t.mock.timers.tick(5000);
  }
  assert.equal(daemon.connections.length, 4);
  assert.deepEqual(log, [["state", false]]);
});

test("hiding the view hangs up without a fallback; showing it follows again", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const view = fakeView();
  const daemon = fakeDaemon();
  const { log, stop } = follow(view, daemon);
  daemon.connections[0].on.snapshot([]);
  view.setVisible(false);
  await settle();
  t.mock.timers.tick(60_000);
  assert.equal(daemon.connections[0].stopped, true);
  assert.equal(daemon.connections.length, 1);
  assert.deepEqual(log, [["snapshot"], ["state", true]]);
  view.setVisible(true);
  assert.equal(daemon.connections.length, 2);
  log.length = 0;
  daemon.connections[1].on.snapshot(["changed while hidden"]);
  assert.deepEqual(log, [
    ["snapshot", "changed while hidden"],
    ["state", true],
  ]);
  stop();
  assert.equal(daemon.connections[1].stopped, true);
});

test("the fallback polls while the stream is down or its own condition holds, and the view shows", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const view = fakeView();
  const daemon = fakeDaemon();
  let muted = false;
  let ticks = 0;
  const follower = {
    action: (on) => {
      muted = on;
    },
    fallback: { poll: () => (ticks += 1), everyMs: 1000, alsoWhile: () => muted },
  };
  const stop = followEvents(view, daemon.open, [follower], 60_000);
  assert.equal(ticks, 1, "a first read before the stream is up");
  daemon.connections[0].on.snapshot([]);
  t.mock.timers.tick(5000);
  assert.equal(ticks, 1, "the stream is up: no poll");
  daemon.connections[0].on.action(true);
  t.mock.timers.tick(1000);
  assert.equal(ticks, 3, "its own condition: at once, then on the interval");
  daemon.connections[0].on.action(false);
  t.mock.timers.tick(5000);
  assert.equal(ticks, 3);
  daemon.connections[0].drop();
  await settle();
  assert.equal(ticks, 4, "a drop reads at once, not an interval later");
  view.setVisible(false);
  t.mock.timers.tick(5000);
  assert.equal(ticks, 4);
  stop();
});
