// SW-1554: the real broker and webhook handler over one in-memory table and set of queues. Every
// machine of a user gets its own copy of an event, and an unused machine's queue goes away.

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { makeAws, makeBroker } from "./lambda/broker.mjs";
import { makeHandler, makeSubs } from "./lambda/handler.mjs";

const LAPTOP = "0b9c1d7e-1111-4222-8333-444455556666";
const LINUX = "7f3e2a10-9999-4888-8777-666655554444";
const SECRET = "0123456789abcdef0123456789";
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const USERS = { ghu_octo: { id: 583, login: "octo" }, ghu_other: { id: 5831, login: "other" } };

/** One AWS account: SQS and DynamoDB in memory, answering the commands the Lambdas send. */
function world() {
  const clock = { t: Date.UTC(2026, 11, 1) };
  const queues = new Map();
  const rows = new Map();
  const C = Object.fromEntries(
    [
      "CreateQueueCommand",
      "DeleteQueueCommand",
      "AssumeRoleCommand",
      "QueryCommand",
      "PutItemCommand",
      "DeleteItemCommand",
    ].map((n) => [
      n,
      class {
        constructor(input) {
          Object.assign(this, { name: n, input });
        }
      },
    ]),
  );
  const send = async ({ name, input }) => {
    switch (name) {
      case "CreateQueueCommand": {
        const url = `https://sqs/${input.QueueName}`;
        if (!queues.has(url)) queues.set(url, []);
        return { QueueUrl: url };
      }
      case "DeleteQueueCommand":
        queues.delete(input.QueueUrl);
        return {};
      case "AssumeRoleCommand":
        return { Credentials: { Expiration: new Date(clock.t + HOUR) } };
      case "PutItemCommand":
        rows.set(`${input.Item.repo.S} ${input.Item.user_id.S}`, input.Item);
        return {};
      case "DeleteItemCommand":
        rows.delete(`${input.Key.repo.S} ${input.Key.user_id.S}`);
        return {};
      case "QueryCommand": {
        const key = input.KeyConditionExpression.split(" ")[0];
        const { ":now": now, ...eq } = input.ExpressionAttributeValues;
        const [{ S: value }] = Object.values(eq);
        const found = [...rows.values()].filter((r) => r[key].S === value);
        return {
          Items: now ? found.filter((r) => Number(r.expires_at?.N) > Number(now.N)) : found,
        };
      }
    }
    throw new Error(`unexpected ${name}`);
  };
  const client = { send };
  const broker = makeBroker({
    allowed: new Set(["583", "5831"]),
    region: "us-east-1",
    now: () => clock.t,
    github: { user: async (t) => USERS[t], repos: async () => ["o/app"] },
    ...makeAws({ sqs: client, sts: client, ddb: client }, C, {
      TABLE_NAME: "Subs",
      QUEUE_PREFIX: "werkmeister-ingest-",
      DLQ_ARN: "arn:dlq",
      POLLER_ROLE_ARN: "arn:role",
    }),
  });
  const webhook = makeHandler({
    secret: SECRET,
    sendTo: async (url, body) => {
      if (!queues.has(url)) throw new Error("no such queue");
      queues.get(url).push(JSON.parse(body).delivery);
    },
    ...makeSubs(client, C, "Subs", () => clock.t),
  });
  return {
    clock,
    queues,
    rows,
    /** One hourly session; no `machine` is a client from before SW-1554. */
    async session(machine, token = "ghu_octo") {
      const r = await broker({
        rawPath: "/session",
        requestContext: { http: { method: "POST" } },
        headers: { authorization: `Bearer ${token}` },
        body: machine && JSON.stringify({ machine }),
      });
      assert.equal(r.statusCode, 200);
      return JSON.parse(r.body).queueUrl;
    },
    async deliver(delivery, type = "pull_request", payload = {}) {
      const body = JSON.stringify({
        action: "opened",
        repository: { full_name: "o/app" },
        ...payload,
      });
      const signature = createHmac("sha256", SECRET).update(body).digest("hex");
      return webhook({
        body,
        headers: {
          "x-github-event": type,
          "x-github-delivery": delivery,
          "x-hub-signature-256": `sha256=${signature}`,
        },
      });
    },
  };
}

test("two machines of one user each get the event; deleting it on one leaves the other's", async () => {
  const w = world();
  const laptop = await w.session(LAPTOP);
  const linux = await w.session(LINUX);
  assert.equal(laptop, `https://sqs/werkmeister-ingest-583-${LAPTOP}`);
  assert.equal(linux, `https://sqs/werkmeister-ingest-583-${LINUX}`);
  // A later session of one machine must not replace the other's subscription.
  await w.session(LAPTOP);

  assert.equal((await w.deliver("d1")).statusCode, 202);
  assert.deepEqual(w.queues.get(laptop), ["d1"]);
  assert.deepEqual(w.queues.get(linux), ["d1"]);

  w.queues.get(laptop).shift();
  assert.deepEqual(w.queues.get(linux), ["d1"]);
});

test("a client that sends no machine id keeps its old queue beside an updated machine", async () => {
  const w = world();
  const old = await w.session(undefined);
  const updated = await w.session(LAPTOP);
  assert.equal(old, "https://sqs/werkmeister-ingest-583");
  await w.deliver("d1");
  assert.deepEqual([w.queues.get(old), w.queues.get(updated)], [["d1"], ["d1"]]);
});

test("a silent machine gets nothing after 24 h; its queue goes after 15 days, never an active one", async () => {
  const w = world();
  const old = await w.session(undefined);
  const retired = await w.session(LINUX);
  const active = await w.session(LAPTOP);
  const other = await w.session(LINUX, "ghu_other");

  w.clock.t += DAY;
  await w.session(LAPTOP);
  await w.deliver("late");
  assert.deepEqual(w.queues.get(active), ["late"]);
  assert.deepEqual(w.queues.get(retired), []);

  w.clock.t += 14 * DAY - HOUR;
  await w.session(LAPTOP);
  assert.ok(w.queues.has(retired), "an hour short of 15 days");

  w.clock.t += HOUR;
  await w.session(LAPTOP);
  assert.deepEqual([...w.queues.keys()].sort(), [active, other].sort());
  assert.ok(!w.queues.has(old));
  const markers = [...w.rows.keys()].filter((k) => k.startsWith("@583 "));
  assert.deepEqual(markers, [`@583 583#${LAPTOP}`]);
});

test("a revoked App drops the rows of every machine of that user, and only that user's", async () => {
  const w = world();
  const mine = [await w.session(undefined), await w.session(LAPTOP), await w.session(LINUX)];
  const other = await w.session(LAPTOP, "ghu_other");
  const r = await w.deliver("rv", "github_app_authorization", {
    action: "revoked",
    sender: { id: 583 },
  });
  assert.equal(r.statusCode, 204);
  await w.deliver("d1");
  assert.deepEqual(
    mine.map((q) => w.queues.get(q)),
    [[], [], []],
  );
  assert.deepEqual(w.queues.get(other), ["d1"]);
  // The machine rows stay, so a later sign-in can still delete the queues.
  assert.equal([...w.rows.keys()].filter((k) => k.startsWith("@583 ")).length, 3);
});
