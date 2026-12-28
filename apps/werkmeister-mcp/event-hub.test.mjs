// The state hub behind GET /api/events/stream. The route itself is covered in daemon-http.test.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { createEventHub } from "./dist/event_hub.js";

const event = (value, over = {}) => ({
  channel: "workspace:/a",
  type: "workspace/status",
  value,
  ...over,
});

/** A client that records what it gets, in order. */
function client() {
  const got = [];
  return {
    got,
    snapshot: (events) => got.push(["snapshot", events.map((e) => e.value)]),
    action: (e) => got.push(["action", e.value]),
  };
}

test("a client gets the kept state first, then each change; an unchanged value sends nothing", async () => {
  const hub = createEventHub();
  const first = client();
  hub.subscribe(first);
  await turn();
  hub.set(event({ n: 1 }));
  hub.set(event({ n: 1 }));
  hub.set(event({ n: 2 }));
  const second = client();
  hub.subscribe(second);
  await turn();
  assert.deepEqual(first.got, [
    ["snapshot", []],
    ["action", { n: 1 }],
    ["action", { n: 2 }],
  ]);
  assert.deepEqual(second.got, [["snapshot", [{ n: 2 }]]]);
});

test("null drops the kept value once", async () => {
  const hub = createEventHub();
  const c = client();
  hub.subscribe(c);
  await turn();
  hub.set(event(null));
  hub.set(event(1));
  hub.set(event(null));
  hub.set(event(null));
  const later = client();
  hub.subscribe(later);
  await turn();
  assert.deepEqual(c.got.slice(1), [
    ["action", 1],
    ["action", null],
  ]);
  assert.deepEqual(later.got, [["snapshot", []]]);
});

test("the snapshot waits for the sources; what is emitted meanwhile follows it", async () => {
  const hub = createEventHub();
  let ready;
  hub.source(async () => {
    await new Promise((r) => {
      ready = r;
    });
    hub.set(event("kept"));
    return () => {};
  });
  const c = client();
  hub.subscribe(c);
  hub.emit(event("once"));
  await turn();
  assert.deepEqual(c.got, []);
  ready();
  await turn();
  assert.deepEqual(c.got, [
    ["snapshot", ["kept"]],
    ["action", "once"],
  ]);
});

test("what a source sets at once is in the first snapshot", async () => {
  const hub = createEventHub();
  hub.source(async () => {
    hub.set(event("at once"));
    return () => {};
  });
  const c = client();
  hub.subscribe(c);
  await turn();
  assert.deepEqual(c.got, [["snapshot", ["at once"]]]);
});

test("a source that fails or hangs does not hold the snapshot back", async () => {
  const errors = [];
  const hub = createEventHub({ readyMs: 20, onError: (e) => errors.push(e.message) });
  hub.source(async () => {
    throw new Error("no docker");
  });
  hub.source(() => new Promise(() => {}));
  const snapshot = await new Promise((resolve) =>
    hub.subscribe({ snapshot: resolve, action: () => {} }),
  );
  assert.deepEqual(snapshot, []);
  assert.deepEqual(errors, ["no docker"]);
});

test("sources run once for all clients, stop with the last one, and leave no stale state", async () => {
  const hub = createEventHub();
  let running = 0;
  hub.source(async () => {
    running += 1;
    return () => {
      running -= 1;
    };
  });
  assert.equal(running, 0);
  const leaveA = hub.subscribe(client());
  const leaveB = hub.subscribe(client());
  await turn();
  assert.equal(running, 1);
  hub.set(event("old"));
  leaveA();
  leaveA();
  assert.equal(running, 1);
  leaveB();
  assert.equal(running, 0);
  hub.set(event("nobody is listening"));
  const c = client();
  hub.subscribe(c);
  await turn();
  assert.equal(running, 1);
  assert.deepEqual(c.got, [["snapshot", []]]);
});

test("a client that leaves before its snapshot stops a source still starting", async () => {
  const hub = createEventHub();
  let ready;
  let stopped = false;
  hub.source(async () => {
    await new Promise((r) => {
      ready = r;
    });
    return () => {
      stopped = true;
    };
  });
  const c = client();
  const leave = hub.subscribe(c);
  await turn();
  leave();
  ready();
  await turn();
  assert.equal(stopped, true);
  assert.deepEqual(c.got, []);
});
