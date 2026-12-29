// SW-1382: the broker mode. Device-flow sign-in, the refresh token kept in secrets.env, and
// hourly POST /session, with GitHub and the broker faked behind `fetch`.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  brokerSessions,
  deviceLogin,
  githubIngestBrokerConfig,
  IngestSignInExpired,
  registryBrokers,
} from "../dist/github_ingest.js";
import { removeSecret } from "../dist/global_config.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ingest-broker-"));
const file = path.join(dir, "config.yaml");
const secrets = path.join(dir, "secrets.env");
process.env.WERKMEISTER_CONFIG_FILE = file;

const BROKER = "https://broker.example/";
const HOUR = 3600_000;

/** A fake GitHub + broker. `routes` maps "METHOD url" to a list of replies, used in order. */
function fake(routes) {
  const calls = [];
  const f = async (url, init = {}) => {
    const key = `${init.method ?? "GET"} ${url}`;
    calls.push({
      key,
      body: init.body ? JSON.parse(init.body) : undefined,
      auth: init.headers?.authorization,
    });
    const queue = routes[key];
    assert.ok(queue?.length, `unexpected request ${key}`);
    const [status, body] = queue.length > 1 ? queue.shift() : queue[0];
    return new Response(JSON.stringify(body), { status });
  };
  return { f, calls };
}

const REFRESH = "POST https://github.com/login/oauth/access_token";
const SESSION = "POST https://broker.example/session";
const token = (n) => [
  200,
  {
    access_token: `ghu_${n}`,
    expires_in: 28800,
    refresh_token: `ghr_${n}`,
    refresh_token_expires_in: 15897600,
  },
];
const session = (now, n = 1) => [
  200,
  {
    queueUrl: "https://sqs/werkmeister-ingest-583231",
    region: "us-east-1",
    credentials: {
      accessKeyId: `ASIA${n}`,
      secretAccessKey: "s",
      sessionToken: "t",
      expiration: new Date(now + HOUR).toISOString(),
    },
  },
];

function clock(start = Date.UTC(2026, 11, 1)) {
  const c = { t: start, now: () => c.t };
  return c;
}

test("githubIngestBrokerConfig: both keys needed, https only, trimmed", () => {
  fs.writeFileSync(file, "github_ingest:\n  broker_url: ' https://b.example/ '\n");
  assert.equal(githubIngestBrokerConfig(), null);
  fs.writeFileSync(file, "github_ingest:\n  broker_url: http://b.example/\n  client_id: Iv1.x\n");
  assert.equal(githubIngestBrokerConfig(), null);
  fs.writeFileSync(
    file,
    "github_ingest:\n  broker_url: ' https://b.example/ '\n  client_id: ' Iv1.x '\n",
  );
  assert.deepEqual(githubIngestBrokerConfig(), {
    brokerUrl: "https://b.example/",
    clientId: "Iv1.x",
  });
  fs.rmSync(file);
});

test("registryBrokers: each distinct valid broker once, with the first repo naming it (SW-1454)", () => {
  const registry = path.join(dir, "services.yaml");
  assert.deepEqual(registryBrokers(), [], "no registry yet");
  const entry = (url, id) => ({ github_ingest: { broker_url: url, client_id: id } });
  const repos = {
    app: { services: [] },
    one: entry(" https://b.example/ ", "Iv1.x"),
    same: entry("https://b.example/", "Iv1.x"),
    noslash: entry("https://B.example", "Iv1.x"),
    http: entry("http://b.example/", "Iv1.x"),
    noid: entry("https://b.example/", ""),
  };
  const one = { repo: "one", brokerUrl: "https://b.example/", clientId: "Iv1.x" };
  fs.writeFileSync(registry, JSON.stringify({ services: {}, repos }));
  assert.deepEqual(registryBrokers(), [one]);
  repos.two = entry("https://c.example/", "Iv1.y");
  fs.writeFileSync(registry, JSON.stringify({ services: {}, repos }));
  assert.deepEqual(registryBrokers(), [
    one,
    { repo: "two", brokerUrl: "https://c.example/", clientId: "Iv1.y" },
  ]);
  fs.rmSync(registry);
});

test("current(): refresh without a client secret, write the rotated token, POST /session with it", async () => {
  const c = clock();
  const { f, calls } = fake({ [REFRESH]: [token(1)], [SESSION]: [session(c.t)] });
  const written = [];
  const s = brokerSessions(
    { brokerUrl: BROKER, clientId: "Iv1.x" },
    { fetch: f, now: c.now, readToken: () => "ghr_0", writeToken: (t) => written.push(t) },
  );
  const got = await s.current();
  assert.equal(got.queueUrl, "https://sqs/werkmeister-ingest-583231");
  assert.equal(got.credentials.accessKeyId, "ASIA1");
  assert.ok(got.credentials.expiration instanceof Date);
  assert.deepEqual(calls[0].body, {
    client_id: "Iv1.x",
    grant_type: "refresh_token",
    refresh_token: "ghr_0",
  });
  assert.equal(calls[1].auth, "Bearer ghu_1");
  assert.deepEqual(written, ["ghr_1"]);
});

test("current(): cached for the hour, new keys 5 min before expiry, a GitHub refresh only after 8 h", async () => {
  const c = clock();
  const { f, calls } = fake({ [REFRESH]: [token(1), token(2)], [SESSION]: [session(c.t)] });
  let stored = "ghr_0";
  const s = brokerSessions(
    { brokerUrl: BROKER, clientId: "Iv1.x" },
    { fetch: f, now: c.now, readToken: () => stored, writeToken: (t) => (stored = t) },
  );
  await s.current();
  c.t += 30 * 60_000;
  await s.current();
  assert.equal(calls.length, 2, "no request inside the hour");
  c.t += 26 * 60_000; // 4 min before the keys expire
  await s.current();
  assert.deepEqual(
    calls.map((x) => x.key),
    [REFRESH, SESSION, SESSION],
  );
  c.t += 8 * HOUR;
  await s.current();
  assert.deepEqual(calls.at(-2).key, REFRESH);
  assert.deepEqual(calls.at(-2).body.refresh_token, "ghr_1");
  assert.equal(stored, "ghr_2");
});

test("a broker 401 refreshes once and retries once; a second 401 is IngestSignInExpired", async () => {
  const c = clock();
  const ok = fake({ [REFRESH]: [token(1), token(2)], [SESSION]: [[401, {}], session(c.t)] });
  const s = brokerSessions(
    { brokerUrl: BROKER, clientId: "x" },
    { fetch: ok.f, now: c.now, readToken: () => "ghr_0", writeToken: () => {} },
  );
  assert.equal((await s.current()).credentials.accessKeyId, "ASIA1");
  assert.deepEqual(
    ok.calls.map((x) => x.key),
    [REFRESH, SESSION, REFRESH, SESSION],
  );

  const bad = fake({ [REFRESH]: [token(1)], [SESSION]: [[401, {}]] });
  const s2 = brokerSessions(
    { brokerUrl: BROKER, clientId: "x" },
    { fetch: bad.f, now: c.now, readToken: () => "ghr_0", writeToken: () => {} },
  );
  await assert.rejects(s2.current(), IngestSignInExpired);
  assert.equal(bad.calls.length, 4);
});

test("bad_refresh_token or no stored token is IngestSignInExpired; the stored token is left alone", async () => {
  const { f, calls } = fake({ [REFRESH]: [[200, { error: "bad_refresh_token" }]] });
  const written = [];
  const s = brokerSessions(
    { brokerUrl: BROKER, clientId: "x" },
    { fetch: f, readToken: () => "ghr_old", writeToken: (t) => written.push(t) },
  );
  await assert.rejects(s.current(), (e) => e.name === "IngestSignInExpired");
  assert.deepEqual(written, []);
  assert.equal(calls.length, 1);

  const none = fake({});
  const s2 = brokerSessions(
    { brokerUrl: BROKER, clientId: "x" },
    { fetch: none.f, readToken: () => undefined },
  );
  await assert.rejects(s2.current(), IngestSignInExpired);
  assert.equal(none.calls.length, 0);
});

test("a 403 from the broker (no readable repo) is not a sign-in expiry", async () => {
  const { f } = fake({
    [REFRESH]: [token(1)],
    [SESSION]: [[403, { error: "no repos", login: "octo" }]],
  });
  const s = brokerSessions(
    { brokerUrl: BROKER, clientId: "x" },
    { fetch: f, readToken: () => "ghr_0", writeToken: () => {} },
  );
  await assert.rejects(
    s.current(),
    (e) => e.name === "BrokerError" && e.status === 403 && e.login === "octo",
  );
});

test("two concurrent current() calls spend the refresh token once", async () => {
  const c = clock();
  const { f, calls } = fake({ [REFRESH]: [token(1)], [SESSION]: [session(c.t)] });
  const s = brokerSessions(
    { brokerUrl: BROKER, clientId: "x" },
    { fetch: f, now: c.now, readToken: () => "ghr_0", writeToken: () => {} },
  );
  const [a, b] = await Promise.all([s.current(), s.current()]);
  assert.equal(a, b);
  assert.equal(calls.filter((x) => x.key === REFRESH).length, 1);
});

test("a machine signed in before SW-1554: no new sign-in, one id made, kept in secrets.env (0600) and sent", async () => {
  const c = clock();
  fs.writeFileSync(secrets, "OTHER=keep\nGITHUB_INGEST_REFRESH_TOKEN=ghr_0\n");
  const { f, calls } = fake({ [REFRESH]: [token(1)], [SESSION]: [session(c.t)] });
  const start = () =>
    brokerSessions({ brokerUrl: BROKER, clientId: "x" }, { fetch: f, now: c.now }).current();
  await start();
  assert.equal(calls[0].body.refresh_token, "ghr_0");
  const { machine } = calls[1].body;
  assert.match(machine, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  assert.equal(
    fs.readFileSync(secrets, "utf8"),
    `OTHER=keep\nGITHUB_INGEST_REFRESH_TOKEN=ghr_1\nGITHUB_INGEST_MACHINE_ID=${machine}\n`,
  );
  assert.equal(fs.statSync(secrets).mode & 0o777, 0o600);
  await start(); // a daemon restart
  assert.deepEqual(calls.at(-1).body, { machine });
  fs.rmSync(secrets);
});

const CODE = "POST https://github.com/login/device/code";

test("deviceLogin: shows the code, waits interval, +5 s on slow_down, returns the tokens", async () => {
  const { f, calls } = fake({
    [CODE]: [
      [
        200,
        {
          device_code: "dc",
          user_code: "ABCD-1234",
          verification_uri: "https://github.com/login/device",
          interval: 5,
          expires_in: 900,
        },
      ],
    ],
    [REFRESH]: [[200, { error: "authorization_pending" }], [200, { error: "slow_down" }], token(1)],
  });
  const waits = [];
  const shown = [];
  const t = await deviceLogin({
    clientId: "Iv1.x",
    fetch: f,
    sleep: async (ms) => waits.push(ms),
    onCode: (c) => shown.push(c),
  });
  assert.deepEqual(shown, [
    { userCode: "ABCD-1234", verificationUri: "https://github.com/login/device" },
  ]);
  assert.deepEqual(waits, [5000, 5000, 10000]);
  assert.equal(t.accessToken, "ghu_1");
  assert.equal(t.refreshToken, "ghr_1");
  assert.deepEqual(calls[0].body, { client_id: "Iv1.x" });
  assert.deepEqual(calls[1].body, {
    client_id: "Iv1.x",
    device_code: "dc",
    grant_type: "urn:ietf:params:oauth:grant-type:device_code",
  });
});

test("deviceLogin: an expired code and a cancel end with their own messages", async () => {
  for (const [error, msg] of [
    ["expired_token", /code expired/],
    ["token_expired", /code expired/],
    ["access_denied", /cancelled/],
  ]) {
    const { f } = fake({
      [CODE]: [[200, { device_code: "dc", user_code: "U", verification_uri: "v", interval: 1 }]],
      [REFRESH]: [[200, { error }]],
    });
    await assert.rejects(
      deviceLogin({ clientId: "x", fetch: f, sleep: async () => {}, onCode: () => {} }),
      msg,
    );
  }
});

test("removeSecret drops only the named lines and keeps the file 0600; no file is a no-op", () => {
  removeSecret("GITHUB_INGEST_ACCESS_KEY_ID");
  assert.ok(!fs.existsSync(secrets));
  fs.writeFileSync(
    secrets,
    "GITHUB_INGEST_ACCESS_KEY_ID=A\nOTHER=keep\nGITHUB_INGEST_ACCESS_KEY_ID=B\n",
    { mode: 0o644 },
  );
  removeSecret("GITHUB_INGEST_ACCESS_KEY_ID");
  assert.equal(fs.readFileSync(secrets, "utf8"), "OTHER=keep\n");
  assert.equal(fs.statSync(secrets).mode & 0o777, 0o600);
  fs.rmSync(secrets);
});
