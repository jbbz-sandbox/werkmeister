// SW-1031: the ingest loop keeps receiving while passes run one at a time behind it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { startGithubIngest } from "./dist/github_ingest.js";

const settle = async () => {
  for (let i = 0; i < 10; i++) await turn();
};

/** `send` is one received batch; `passes` are the running ones, each ended by the test. */
function start(t) {
  const h = { acked: [], passes: [], changed: [], receiving: [], failAck: new Set() };
  let next;
  const loop = startGithubIngest(
    { receive: () => new Promise((ok, fail) => (next = { ok, fail })) },
    {
      watch: ({ repo }) =>
        new Promise((resolve, reject) =>
          h.passes.push({
            repo,
            end: async () => (resolve({ lines: [] }), await settle()),
            fail: async () => (reject(new Error("gh down")), await settle()),
          }),
        ),
      track: (work) => work(),
      log: () => {},
      sleep: async () => {},
      changed: (repo) => h.changed.push(repo),
      onReceiving: (on) => h.receiving.push(on),
    },
  );
  t.after(() => loop.stop());
  /** Each message: `<delivery>` or `<delivery>:<handle>`, on *repo*. */
  h.send = async (repo, ...ids) => {
    next.ok(
      ids.map((id) => ({
        body: JSON.stringify({ delivery: id.split(":")[0], event: "check_run", repo }),
        ack: async () => {
          if (h.failAck.has(id)) throw new Error("handle expired");
          h.acked.push(id);
        },
      })),
    );
    await settle();
  };
  h.error = async () => {
    next.fail(new Error("offline"));
    await settle();
  };
  return h;
}

test("events behind a running pass are told at once, and share the next pass", async (t) => {
  const h = start(t);
  await h.send("o/app", "d1");
  await h.send("o/app", "d2");
  await h.send("O/App", "d3");
  await h.send("o/lib", "d4");
  assert.deepEqual(h.changed, ["o/app", "o/app", "o/app", "o/lib"]);
  assert.equal(h.passes.length, 1, "one pass at a time");
  assert.deepEqual(h.acked, [], "acked only once its pass succeeded");
  await h.passes[0].end();
  assert.deepEqual(h.acked, ["d1"]);
  assert.equal(h.passes.length, 2);
  await h.passes[1].end();
  assert.deepEqual(h.acked, ["d1", "d2", "d3"]);
  assert.equal(h.passes[2].repo, "o/lib");
  await h.passes[2].end();
  assert.deepEqual(h.acked, ["d1", "d2", "d3", "d4"]);
  assert.equal(h.passes.length, 3);
});

test("a redelivery of a message in hand, waiting or running, starts no second pass", async (t) => {
  const h = start(t);
  await h.send("o/app", "d1");
  await h.send("o/app", "d1:again");
  await h.send("o/lib", "d2");
  await h.send("o/lib", "d2:again");
  assert.deepEqual(h.changed, ["o/app", "o/lib"], "nothing new to tell");
  await h.passes[0].end();
  await h.passes[1].end();
  assert.equal(h.passes.length, 2);
  assert.deepEqual(h.acked, ["d1", "d2", "d2:again"]);
  await h.send("o/app", "d1:third");
  assert.equal(h.passes.length, 2);
  assert.equal(h.acked.at(-1), "d1:third");
});

test("a failed ack does not bring a second pass; a failed pass does", async (t) => {
  const h = start(t);
  h.failAck.add("d1");
  await h.send("o/app", "d1");
  await h.passes[0].end();
  await h.send("o/app", "d1:again");
  assert.equal(h.passes.length, 1);
  assert.deepEqual(h.acked, ["d1:again"]);
  await h.send("o/app", "d2");
  await h.passes[1].fail();
  assert.deepEqual(h.acked, ["d1:again"]);
  await h.send("o/app", "d2:again");
  assert.equal(h.passes.length, 3);
});

test("onReceiving hears each change once", async (t) => {
  const h = start(t);
  await h.send("o/app");
  await h.send("o/app");
  await h.error();
  await h.error();
  await h.send("o/app");
  assert.deepEqual(h.receiving, [true, false, true]);
});
