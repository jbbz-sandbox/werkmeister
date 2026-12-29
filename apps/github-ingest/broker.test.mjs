// SW-1382: the broker's POST /session, with GitHub and AWS stubbed.

import assert from "node:assert/strict";
import { test } from "node:test";
import { githubApi, makeAws, makeBroker } from "./lambda/broker.mjs";

const TOKEN = "ghu_secret_token_value";
const NOW = Date.UTC(2026, 11, 1);
const EXP = new Date(NOW + 3600_000);

function setup({
  user = { id: 583231, login: "octo" },
  repos = async () => ["o/app", "o/api"],
  rows = [],
  machines = [],
  remove = async () => {},
} = {}) {
  const calls = [];
  const table = new Set(rows);
  const broker = makeBroker({
    region: "us-east-1",
    now: () => NOW,
    github: {
      user: async (t) => (calls.push(["user", t]), user),
      repos: async (t) => (calls.push(["repos"]), repos(t)),
    },
    subs: {
      list: async () => [...table],
      put: async (row) => {
        calls.push(["put", row]);
        table.add(row.repo);
      },
      del: async (repo, id) => {
        calls.push(["del", repo, id]);
        table.delete(repo);
      },
      machines: async () => machines,
    },
    queues: {
      ensure: async (id) => (calls.push(["ensure", id]), `https://sqs/werkmeister-ingest-${id}`),
      remove: async (url) => (calls.push(["remove", url]), remove(url)),
    },
    sts: {
      assume: async (id) => (
        calls.push(["assume", id]),
        { accessKeyId: "ASIA", secretAccessKey: "sek", sessionToken: "st", expiration: EXP }
      ),
    },
  });
  const call = (
    headers = { authorization: `Bearer ${TOKEN}` },
    method = "POST",
    path = "/session",
    extra = {},
  ) => broker({ rawPath: path, requestContext: { http: { method } }, headers, ...extra });
  return { calls, table, call };
}

/** Run with console captured, so a test can show no line carries the token. */
async function quiet(fn) {
  const lines = [];
  const { log, error } = console;
  console.log = console.error = (...a) => lines.push(a.join(" "));
  try {
    return { result: await fn(), lines };
  } finally {
    Object.assign(console, { log, error });
  }
}

test("no bearer token is 401; another path or method is 404", async () => {
  const { calls, call } = setup();
  assert.equal((await call({})).statusCode, 401);
  assert.equal((await call({ authorization: "Basic x" })).statusCode, 401);
  assert.equal((await call(undefined, "GET")).statusCode, 404);
  assert.equal((await call(undefined, "POST", "/other")).statusCode, 404);
  assert.deepEqual(calls, []);
});

test("a token GitHub rejects is 401", async () => {
  const { calls, call } = setup({ user: null });
  assert.equal((await call()).statusCode, 401);
  assert.deepEqual(calls, [["user", TOKEN]]);
});

test("a user with no repos is 403: no queue or keys, old repo rows go, the sweep's marker stays", async () => {
  const { calls, table, call } = setup({ repos: async () => [], rows: ["@583231", "o/gone"] });
  const r = await call();
  assert.equal(r.statusCode, 403);
  assert.deepEqual(JSON.parse(r.body), { error: "no repos", login: "octo" });
  assert.deepEqual(calls, [["user", TOKEN], ["repos"], ["del", "o/gone", "583231"]]);
  assert.deepEqual([...table], ["@583231"]);
});

test("access is a readable repo under an allowed owner, whatever its case; another owner's is 403", async () => {
  const f = async (url) =>
    Response.json(
      url.includes("/repositories")
        ? { repositories: [{ full_name: "Acme/app", permissions: { pull: true } }] }
        : { installations: [{ id: 7 }] },
    );
  for (const [owners, status] of [
    [["acme"], 200],
    [["acm", "other"], 403],
    [[], 403],
  ]) {
    const { calls, call } = setup({ repos: githubApi(new Set(owners), f).repos });
    const { result: r } = await quiet(() => call());
    assert.equal(r.statusCode, status, `${owners}`);
    assert.equal(
      calls.some(([n]) => n === "assume"),
      status === 200,
    );
  }
});

test("success: rows rewritten to the readable repos, queue ensured, 1 h keys returned", async () => {
  const { calls, table, call } = setup({ rows: ["o/gone", "o/app"] });
  const { result: r, lines } = await quiet(() => call());
  assert.equal(r.statusCode, 200);
  assert.deepEqual(JSON.parse(r.body), {
    queueUrl: "https://sqs/werkmeister-ingest-583231",
    region: "us-east-1",
    credentials: {
      accessKeyId: "ASIA",
      secretAccessKey: "sek",
      sessionToken: "st",
      expiration: EXP.toISOString(),
    },
  });
  assert.deepEqual([...table].sort(), ["@583231", "o/api", "o/app"]);
  const own = { user_id: "583231", queue_url: "https://sqs/werkmeister-ingest-583231" };
  const row = { ...own, expires_at: NOW / 1000 + 86400 };
  assert.deepEqual(calls, [
    ["user", TOKEN],
    ["repos"],
    ["ensure", "583231"],
    ["put", { repo: "@583231", ...own, last_seen: NOW / 1000 }],
    ["put", { repo: "o/app", ...row }],
    ["put", { repo: "o/api", ...row }],
    ["del", "o/gone", "583231"],
    ["assume", "583231"],
  ]);
  assert.deepEqual(lines, ["session: user_id=583231 login=octo repos=2"]);
});

const MACHINE = "0b9c1d7e-1111-4222-8333-444455556666";
const withBody = (call, body, isBase64Encoded = false) =>
  quiet(() => call(undefined, "POST", "/session", { body, isBase64Encoded }));

test("a machine id names the queue and the rows; a base64 body (Function URL encoding) works too", async () => {
  const body = JSON.stringify({ machine: MACHINE });
  for (const [text, b64] of [
    [body, false],
    [Buffer.from(body).toString("base64"), true],
  ]) {
    const { calls, call } = setup();
    const { result: r } = await withBody(call, text, b64);
    assert.equal(JSON.parse(r.body).queueUrl, `https://sqs/werkmeister-ingest-583231-${MACHINE}`);
    assert.deepEqual(
      new Set(calls.filter(([n]) => n === "put").map(([, row]) => row.user_id)),
      new Set([`583231#${MACHINE}`]),
    );
    assert.deepEqual(calls.at(-1), ["assume", "583231"]);
  }
});

test("a machine id that isn't a lowercase UUID is 400 before any GitHub or AWS call", async () => {
  for (const body of [
    "not json",
    "null",
    "{}",
    JSON.stringify({ machine: 7 }),
    JSON.stringify({ machine: "" }),
    JSON.stringify({ machine: MACHINE.toUpperCase() }),
    JSON.stringify({ machine: `${MACHINE}0` }),
    JSON.stringify({ machine: `${MACHINE}\n` }),
    JSON.stringify({ machine: "x#583231" }),
  ]) {
    const { calls, call } = setup();
    assert.equal((await withBody(call, body)).result.statusCode, 400, body);
    assert.deepEqual(calls, []);
  }
});

test("a queue that can't be deleted keeps its row for the next session, which still gets its keys", async () => {
  const stale = { user_id: "583231#old", queue_url: "https://sqs/old", last_seen: 0 };
  const { calls, call } = setup({
    machines: [stale],
    remove: async () => {
      throw new Error("AccessDenied");
    },
  });
  const { result: r, lines } = await quiet(() => call());
  assert.equal(r.statusCode, 200);
  assert.ok(calls.some(([n, url]) => n === "remove" && url === stale.queue_url));
  assert.ok(!calls.some(([n]) => n === "del"));
  assert.ok(lines.includes("sweep failed: AccessDenied"));
});

test("queues.remove: a queue already gone counts as deleted, any other error is thrown", async () => {
  class DeleteQueueCommand {}
  const remove = (name) =>
    makeAws(
      {
        sqs: {
          send: async () => {
            throw Object.assign(new Error(name), { name });
          },
        },
      },
      { DeleteQueueCommand },
      {},
    ).queues.remove("https://sqs/q");
  await remove("QueueDoesNotExist");
  await assert.rejects(remove("AccessDenied"), /AccessDenied/);
});

test("an upstream failure is 502 and no response or log line carries the token", async () => {
  const { call } = setup();
  const broker = makeBroker({
    region: "r",
    github: {
      user: async () => ({ id: 1, login: "u" }),
      repos: async () => {
        throw new Error(`GitHub /user/installations: HTTP 500`);
      },
    },
  });
  const { result: r, lines } = await quiet(() =>
    broker({
      rawPath: "/session",
      requestContext: { http: { method: "POST" } },
      headers: { authorization: `Bearer ${TOKEN}` },
    }),
  );
  assert.equal(r.statusCode, 502);
  for (const text of [r.body, ...lines]) assert.ok(!text.includes(TOKEN), text);
  assert.ok(lines.some((l) => l.includes("HTTP 500")));
  assert.equal((await call()).statusCode, 200);
});

test("github.repos: follows Link rel=next and keeps only repos with pull permission", async () => {
  const seen = [];
  const pages = {
    "/user/installations?per_page=100": { body: { installations: [{ id: 7 }] } },
    "/user/installations/7/repositories?per_page=100": {
      body: {
        repositories: [
          { full_name: "o/a", permissions: { pull: true } },
          { full_name: "o/b", permissions: { pull: false } },
        ],
      },
      link: '<https://api.github.com/user/installations/7/repositories?per_page=100&page=2>; rel="next"',
    },
    "/user/installations/7/repositories?per_page=100&page=2": {
      body: { repositories: [{ full_name: "o/c", permissions: { pull: true } }] },
    },
  };
  const f = async (url, init) => {
    const u = new URL(url);
    seen.push([u.pathname + u.search, init.headers.authorization]);
    const p = pages[u.pathname + u.search];
    return new Response(JSON.stringify(p.body), { headers: p.link ? { link: p.link } : {} });
  };
  assert.deepEqual(await githubApi(new Set(["o"]), f).repos(TOKEN), ["o/a", "o/c"]);
  assert.equal(seen.length, 3);
  assert.ok(seen.every(([, a]) => a === `Bearer ${TOKEN}`));
});

test("github.user: 401 is null; another failure throws without the token", async () => {
  const api = (status) => githubApi(new Set(), async () => new Response("{}", { status }));
  assert.equal(await api(401).user(TOKEN), null);
  await assert.rejects(
    api(500).user(TOKEN),
    (e) => /HTTP 500/.test(e.message) && !e.message.includes(TOKEN),
  );
});

test("AWS commands: CreateQueue with the shared queue's attributes, AssumeRole 1 h tagged gh_user_id", async () => {
  const sent = [];
  const C = Object.fromEntries(
    [
      "CreateQueueCommand",
      "AssumeRoleCommand",
      "QueryCommand",
      "PutItemCommand",
      "DeleteItemCommand",
    ].map((n) => [
      n,
      class {
        constructor(input) {
          this.name = n;
          this.input = input;
        }
      },
    ]),
  );
  const client = (reply) => ({ send: async (cmd) => (sent.push([cmd.name, cmd.input]), reply) });
  const aws = makeAws(
    {
      sqs: client({ QueueUrl: "https://sqs/werkmeister-ingest-583231" }),
      sts: client({
        Credentials: { AccessKeyId: "A", SecretAccessKey: "S", SessionToken: "T", Expiration: EXP },
      }),
      ddb: client({
        Items: [
          {
            repo: { S: "o/app" },
            user_id: { S: "583231" },
            queue_url: { S: "https://sqs/q" },
            last_seen: { N: "7" },
          },
        ],
      }),
    },
    C,
    {
      TABLE_NAME: "Subs",
      QUEUE_PREFIX: "werkmeister-ingest-",
      DLQ_ARN: "arn:dlq",
      POLLER_ROLE_ARN: "arn:role",
    },
  );
  assert.equal(await aws.queues.ensure("583231"), "https://sqs/werkmeister-ingest-583231");
  assert.deepEqual(await aws.sts.assume("583231"), {
    accessKeyId: "A",
    secretAccessKey: "S",
    sessionToken: "T",
    expiration: EXP,
  });
  assert.deepEqual(await aws.subs.list("583231"), ["o/app"]);
  assert.deepEqual(sent.slice(0, 2), [
    [
      "CreateQueueCommand",
      {
        QueueName: "werkmeister-ingest-583231",
        Attributes: {
          MessageRetentionPeriod: "1209600",
          VisibilityTimeout: "120",
          RedrivePolicy: JSON.stringify({ deadLetterTargetArn: "arn:dlq", maxReceiveCount: 5 }),
        },
      },
    ],
    [
      "AssumeRoleCommand",
      {
        RoleArn: "arn:role",
        RoleSessionName: "werkmeister-ingest-583231",
        DurationSeconds: 3600,
        Tags: [{ Key: "gh_user_id", Value: "583231" }],
      },
    ],
  ]);
  assert.equal(sent[2][1].IndexName, "byUser");
  assert.deepEqual(await aws.subs.machines("@583231"), [
    { user_id: "583231", queue_url: "https://sqs/q", last_seen: 7 },
  ]);
  // A read that lags the session's own write would sweep the caller's queue.
  assert.equal(sent[3][1].ConsistentRead, true);
});
