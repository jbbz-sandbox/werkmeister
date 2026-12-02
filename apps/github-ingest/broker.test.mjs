// SW-1382: the broker's POST /session, with GitHub and AWS stubbed.

import assert from "node:assert/strict";
import { test } from "node:test";
import { githubApi, makeAws, makeBroker } from "./lambda/broker.mjs";

const TOKEN = "ghu_secret_token_value";
const NOW = Date.UTC(2026, 11, 1);
const EXP = new Date(NOW + 3600_000);

function setup({ allowed = ["583231"], user = { id: 583231, login: "octo" }, rows = [] } = {}) {
  const calls = [];
  const table = new Set(rows);
  const broker = makeBroker({
    allowed: new Set(allowed),
    region: "us-east-1",
    now: () => NOW,
    github: {
      user: async (t) => (calls.push(["user", t]), user),
      repos: async () => (calls.push(["repos"]), ["o/app", "o/api"]),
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
    },
    queues: {
      ensure: async (id) => (calls.push(["ensure", id]), `https://sqs/werkmeister-ingest-${id}`),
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
  ) => broker({ rawPath: path, requestContext: { http: { method } }, headers });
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

test("a user not on AllowedUserIds is 403 and gets no queue, rows or keys", async () => {
  for (const allowed of [["1"], []]) {
    const { calls, call } = setup({ allowed });
    const r = await call();
    assert.equal(r.statusCode, 403);
    assert.deepEqual(JSON.parse(r.body), { error: "not allowed", login: "octo" });
    assert.deepEqual(calls, [["user", TOKEN]]);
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
  assert.deepEqual([...table].sort(), ["o/api", "o/app"]);
  const row = {
    user_id: "583231",
    queue_url: "https://sqs/werkmeister-ingest-583231",
    expires_at: NOW / 1000 + 86400,
  };
  assert.deepEqual(calls, [
    ["user", TOKEN],
    ["repos"],
    ["ensure", "583231"],
    ["put", { repo: "o/app", ...row }],
    ["put", { repo: "o/api", ...row }],
    ["del", "o/gone", "583231"],
    ["assume", "583231"],
  ]);
  assert.deepEqual(lines, ["session: user_id=583231 login=octo repos=2"]);
});

test("an upstream failure is 502 and no response or log line carries the token", async () => {
  const { call } = setup();
  const broker = makeBroker({
    allowed: new Set(["1"]),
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
  assert.deepEqual(await githubApi(f).repos(TOKEN), ["o/a", "o/c"]);
  assert.equal(seen.length, 3);
  assert.ok(seen.every(([, a]) => a === `Bearer ${TOKEN}`));
});

test("github.user: 401 is null; another failure throws without the token", async () => {
  const api = (status) => githubApi(async () => new Response("{}", { status }));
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
      ddb: client({ Items: [{ repo: { S: "o/app" }, user_id: { S: "583231" } }] }),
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
});
