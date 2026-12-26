// SW-583: the Lambda is the public trust boundary. Only a correctly signed, selected event reaches the queue.

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { makeHandler, makeSubs } from "./lambda/handler.mjs";

const SECRET = "0123456789abcdef0123456789";
const sign = (body, secret = SECRET) =>
  `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
const PAYLOAD = JSON.stringify({ action: "opened", repository: { full_name: "o/app" } });

function setup({ send } = {}) {
  const sent = [];
  const handler = makeHandler({
    secret: SECRET,
    send:
      send ??
      (async (b) => {
        sent.push(JSON.parse(b));
      }),
  });
  const call = (body, headers = {}, extra = {}) =>
    handler({
      body,
      headers: { "x-github-event": "pull_request", "x-github-delivery": "d1", ...headers },
      ...extra,
    });
  return { sent, call };
}

test("a signed pull_request is queued as {delivery, event, action, repo}: 202", async () => {
  const { sent, call } = setup();
  const r = await call(PAYLOAD, { "x-hub-signature-256": sign(PAYLOAD) });
  assert.equal(r.statusCode, 202);
  assert.deepEqual(sent, [
    { delivery: "d1", event: "pull_request", action: "opened", repo: "o/app" },
  ]);
});

test("missing, malformed or wrong signatures are 401 and never queued", async () => {
  const { sent, call } = setup();
  for (const sig of [
    undefined,
    "",
    "sha1=abc",
    "sha256=xyz",
    sign(PAYLOAD).toUpperCase(),
    sign(PAYLOAD, "another-secret-another-secret"),
    sign(`${PAYLOAD} `),
  ]) {
    const headers = sig === undefined ? {} : { "x-hub-signature-256": sig };
    assert.equal((await call(PAYLOAD, headers)).statusCode, 401, String(sig));
  }
  assert.deepEqual(sent, []);
});

test("a base64 body (Function URL encoding) is checked over its decoded bytes", async () => {
  const { sent, call } = setup();
  const r = await call(
    Buffer.from(PAYLOAD).toString("base64"),
    { "x-hub-signature-256": sign(PAYLOAD) },
    { isBase64Encoded: true },
  );
  assert.equal(r.statusCode, 202);
  assert.equal(sent.length, 1);
});

test("unselected events and payloads without a repo are 204, not queued", async () => {
  const { sent, call } = setup();
  for (const event of ["ping", "push", "installation"])
    assert.equal(
      (await call(PAYLOAD, { "x-github-event": event, "x-hub-signature-256": sign(PAYLOAD) }))
        .statusCode,
      204,
    );
  const noRepo = JSON.stringify({ action: "created" });
  assert.equal((await call(noRepo, { "x-hub-signature-256": sign(noRepo) })).statusCode, 204);
  assert.deepEqual(sent, []);
});

test("an empty secret fails closed: 500 even for a request signed with the empty key", async () => {
  const sent = [];
  const handler = makeHandler({ secret: "", send: async (b) => sent.push(b) });
  const r = await handler({
    body: PAYLOAD,
    headers: { "x-github-event": "pull_request", "x-hub-signature-256": sign(PAYLOAD, "") },
  });
  assert.equal(r.statusCode, 500);
  assert.deepEqual(sent, []);
});

test("a failed send is 500, so GitHub records the delivery as failed", async () => {
  const { call } = setup({
    send: async () => {
      throw new Error("sqs down");
    },
  });
  assert.equal((await call(PAYLOAD, { "x-hub-signature-256": sign(PAYLOAD) })).statusCode, 500);
});

// SW-1382: fan-out to each subscriber's queue, and App events that take access away.

function fanout({ subs = [], shared = true, failOn } = {}) {
  const sent = [];
  const dropped = { repos: [], users: [] };
  const looked = [];
  const handler = makeHandler({
    secret: SECRET,
    send: shared ? async (b) => sent.push(["shared", JSON.parse(b)]) : null,
    subscribers: async (repo) => {
      looked.push(repo);
      return subs;
    },
    sendTo: async (q, b) => {
      if (q === failOn) throw new Error("queue gone");
      sent.push([q, JSON.parse(b)]);
    },
    dropRepos: async (r) => {
      dropped.repos.push(...r);
    },
    dropUser: async (u) => {
      dropped.users.push(u);
    },
  });
  const call = (event, payload) => {
    const body = JSON.stringify(payload);
    return handler({
      body,
      headers: {
        "x-github-event": event,
        "x-github-delivery": "d1",
        "x-hub-signature-256": sign(body),
      },
    });
  };
  return { sent, dropped, looked, call };
}

const SUBS = [
  { user_id: "1", queue_url: "https://sqs/werkmeister-ingest-1" },
  { user_id: "2", queue_url: "https://sqs/werkmeister-ingest-2" },
];
const MSG = { delivery: "d1", event: "pull_request", action: "opened", repo: "o/app" };

test("an event goes to the shared queue and to each subscriber's queue, same body: 202", async () => {
  const { sent, call } = fanout({ subs: SUBS });
  const r = await call("pull_request", JSON.parse(PAYLOAD));
  assert.equal(r.statusCode, 202);
  assert.deepEqual(sent, [
    ["shared", MSG],
    ["https://sqs/werkmeister-ingest-1", MSG],
    ["https://sqs/werkmeister-ingest-2", MSG],
  ]);
});

test("no shared queue and no subscribers: 204 after the lookup ran", async () => {
  const { sent, looked, call } = fanout({ shared: false });
  assert.equal((await call("pull_request", JSON.parse(PAYLOAD))).statusCode, 204);
  assert.deepEqual(looked, ["o/app"]);
  assert.deepEqual(sent, []);
});

test("one failed subscriber send is 500; the other queues still get the event", async () => {
  const { sent, call } = fanout({ subs: SUBS, failOn: SUBS[0].queue_url });
  assert.equal((await call("pull_request", JSON.parse(PAYLOAD))).statusCode, 500);
  assert.deepEqual(
    sent.map(([q]) => q),
    ["shared", SUBS[1].queue_url],
  );
});

test("installation_repositories removed drops those repos' rows: 204, nothing sent", async () => {
  const { sent, dropped, call } = fanout({ subs: SUBS });
  const r = await call("installation_repositories", {
    action: "removed",
    repositories_removed: [{ full_name: "o/app" }, { full_name: "o/api" }],
    repository: { full_name: "o/app" },
  });
  assert.equal(r.statusCode, 204);
  assert.deepEqual(dropped.repos, ["o/app", "o/api"]);
  assert.deepEqual(sent, []);
});

test("installation deleted drops its repos; installation created drops nothing", async () => {
  const { dropped, call } = fanout();
  const repositories = [{ full_name: "o/app" }];
  assert.equal((await call("installation", { action: "deleted", repositories })).statusCode, 204);
  assert.equal((await call("installation", { action: "created", repositories })).statusCode, 204);
  assert.deepEqual(dropped.repos, ["o/app"]);
});

test("github_app_authorization revoked drops every row of the sender", async () => {
  const { dropped, call } = fanout();
  const r = await call("github_app_authorization", { action: "revoked", sender: { id: 583231 } });
  assert.equal(r.statusCode, 204);
  assert.deepEqual(dropped.users, ["583231"]);
});

test("a failed unsubscribe is 500, so GitHub records the delivery as failed", async () => {
  const handler = makeHandler({
    secret: SECRET,
    dropUser: async () => {
      throw new Error("ddb down");
    },
  });
  const body = JSON.stringify({ action: "revoked", sender: { id: 1 } });
  const r = await handler({
    body,
    headers: { "x-github-event": "github_app_authorization", "x-hub-signature-256": sign(body) },
  });
  assert.equal(r.statusCode, 500);
});

test("an unsigned revoke is 401 and drops nothing", async () => {
  const { dropped, call } = fanout();
  const handler = makeHandler({ secret: SECRET, dropUser: async (u) => dropped.users.push(u) });
  const body = JSON.stringify({ action: "revoked", sender: { id: 1 } });
  const r = await handler({ body, headers: { "x-github-event": "github_app_authorization" } });
  assert.equal(r.statusCode, 401);
  assert.deepEqual(dropped.users, []);
  // The same body signed does reach dropUser, so the 401 is the signature check.
  assert.equal((await call("github_app_authorization", JSON.parse(body))).statusCode, 204);
  assert.deepEqual(dropped.users, ["1"]);
});

test("makeSubs: the real Query/DeleteItem inputs for lookup, repo drop and user drop", async () => {
  const sent = [];
  const C = Object.fromEntries(
    ["QueryCommand", "DeleteItemCommand"].map((n) => [
      n,
      class {
        constructor(input) {
          this.name = n;
          this.input = input;
        }
      },
    ]),
  );
  const row = { repo: { S: "o/app" }, user_id: { S: "1" }, queue_url: { S: "https://sqs/q1" } };
  const ddb = {
    send: async (cmd) => {
      sent.push([cmd.name, cmd.input]);
      return cmd.name === "QueryCommand" ? { Items: [row] } : {};
    },
  };
  const subs = makeSubs(ddb, C, "Subs", () => 1_700_000_000_000);

  assert.deepEqual(await subs.subscribers("o/app"), [
    { user_id: "1", queue_url: "https://sqs/q1" },
  ]);
  await subs.dropRepos(["o/app"]);
  await subs.dropUser("1");
  const del = [
    "DeleteItemCommand",
    { TableName: "Subs", Key: { repo: { S: "o/app" }, user_id: { S: "1" } } },
  ];
  assert.deepEqual(sent, [
    [
      "QueryCommand",
      {
        TableName: "Subs",
        KeyConditionExpression: "repo = :r",
        FilterExpression: "expires_at > :now",
        ExpressionAttributeValues: { ":r": { S: "o/app" }, ":now": { N: "1700000000" } },
      },
    ],
    [
      "QueryCommand",
      {
        TableName: "Subs",
        IndexName: undefined,
        KeyConditionExpression: "repo = :v",
        ExpressionAttributeValues: { ":v": { S: "o/app" } },
      },
    ],
    del,
    [
      "QueryCommand",
      {
        TableName: "Subs",
        IndexName: undefined,
        KeyConditionExpression: "repo = :v",
        ExpressionAttributeValues: { ":v": { S: "@1" } },
      },
    ],
    [
      "QueryCommand",
      {
        TableName: "Subs",
        IndexName: "byUser",
        KeyConditionExpression: "user_id = :v",
        ExpressionAttributeValues: { ":v": { S: "1" } },
      },
    ],
    del,
  ]);
});
