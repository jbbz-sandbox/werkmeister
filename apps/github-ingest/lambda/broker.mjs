// SW-1382: POST /session trades a GitHub App user token (ghu_) for 1-hour keys that reach only
// the caller's own queues. The token is the trust boundary: GitHub says who the caller is.
// SW-1554: each machine has its own queue and rows, under `user_id` = `<user id>#<machine id>`.
// A client that sends no machine id (before SW-1554) keeps the plain `<user id>` rows and queue.

const DAY_S = 86400;
// Rows expire after a day and SQS keeps a message 14 days, so a queue unused this long is empty.
const STALE_S = 15 * DAY_S;
const MACHINE_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const GH = "https://api.github.com";

/**
 * @typedef {{ accessKeyId: string, secretAccessKey: string, sessionToken: string, expiration: Date }} Keys
 * @typedef {{
 *   region: string,
 *   github: { user(token: string): Promise<{ id: number, login: string } | null>, repos(token: string): Promise<string[]> },
 *   subs: {
 *     list(member: string): Promise<string[]>,
 *     put(row: { repo: string, user_id: string, queue_url: string, expires_at?: number, last_seen?: number }): Promise<void>,
 *     del(repo: string, member: string): Promise<void>,
 *     machines(marker: string): Promise<{ user_id: string, queue_url: string, last_seen: number }[]>,
 *   },
 *   queues: { ensure(suffix: string): Promise<string>, remove(queueUrl: string): Promise<void> },
 *   sts: { assume(userId: string): Promise<Keys> },
 *   now?: () => number,
 * }} BrokerDeps
 */

const json = (statusCode, body) => ({
  statusCode,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

/** The body's machine id: undefined without a body (an older client), null when it isn't a UUID. */
function machineOf(event) {
  if (!event.body) return undefined;
  try {
    const raw = Buffer.from(event.body, event.isBase64Encoded ? "base64" : "utf8");
    const { machine } = JSON.parse(raw.toString("utf8"));
    return typeof machine === "string" && MACHINE_ID.test(machine) ? machine : null;
  } catch {
    return null;
  }
}

/** @param {BrokerDeps} deps */
export function makeBroker(deps) {
  const now = deps.now ?? Date.now;

  /** Rewrite one machine's rows to `repos`. Its marker row has no expires_at: the sweep needs it. */
  async function subscribe(machine, marker, repos, nowS) {
    await deps.subs.put({ repo: marker, ...machine, last_seen: nowS });
    for (const repo of repos) await deps.subs.put({ repo, ...machine, expires_at: nowS + DAY_S });
    await prune(machine.user_id, [marker, ...repos]);
  }

  /** Rows for repos the user can no longer read go now, not at their expires_at. */
  async function prune(member, keep) {
    for (const repo of await deps.subs.list(member))
      if (!keep.includes(repo)) await deps.subs.del(repo, member);
  }

  /** Delete the queues of the user's machines not seen for STALE_S; a failure waits for the next session. */
  async function sweep(marker, nowS) {
    try {
      for (const m of await deps.subs.machines(marker)) {
        if (m.last_seen > nowS - STALE_S) continue;
        // shortcut: a machine returning at this very moment loses its queue until its next hourly
        // session, make the row delete conditional on last_seen if that is ever seen.
        await deps.queues.remove(m.queue_url);
        await deps.subs.del(marker, m.user_id);
        console.log(`swept: ${m.queue_url}`);
      }
    } catch (e) {
      console.error(`sweep failed: ${e instanceof Error ? e.message : e}`);
    }
  }

  return async (event) => {
    const http = event.requestContext?.http ?? {};
    if (http.method !== "POST" || (event.rawPath ?? http.path) !== "/session")
      return json(404, { error: "not found" });
    const auth = event.headers?.authorization ?? "";
    const token = /^Bearer (\S+)$/.exec(auth)?.[1];
    if (!token) return json(401, { error: "missing bearer token" });
    const machine = machineOf(event);
    if (machine === null) return json(400, { error: "bad machine id" });
    try {
      const user = await deps.github.user(token);
      if (!user) return json(401, { error: "github rejected the token" });
      const id = String(user.id);
      const member = machine ? `${id}#${machine}` : id;
      // A repo name always has a "/", so this key can't be one.
      const marker = `@${id}`;

      const repos = await deps.github.repos(token);
      if (!repos.length) {
        // The marker stays: the sweep finds the queue by it.
        await prune(member, [marker]);
        return json(403, { error: "no repos", login: user.login });
      }

      const queueUrl = await deps.queues.ensure(machine ? `${id}-${machine}` : id);
      const nowS = Math.floor(now() / 1000);
      await subscribe({ user_id: member, queue_url: queueUrl }, marker, repos, nowS);
      await sweep(marker, nowS);
      const keys = await deps.sts.assume(id);
      console.log(`session: user_id=${id} login=${user.login} repos=${repos.length}`);
      return json(200, {
        queueUrl,
        region: deps.region,
        credentials: { ...keys, expiration: new Date(keys.expiration).toISOString() },
      });
    } catch (e) {
      console.error(`session failed: ${e instanceof Error ? e.message : e}`);
      return json(502, { error: "upstream failed" });
    }
  };
}

/**
 * @param {Set<string>} owners lowercase GitHub owners whose repos grant access; empty grants nobody
 * @param {typeof fetch} f
 */
export function githubApi(owners, f = fetch) {
  const get = (token, url) =>
    f(url, {
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "werkmeister-github-ingest-broker",
      },
    });
  const ok = async (res) => {
    if (!res.ok) throw new Error(`GitHub ${new URL(res.url || GH).pathname}: HTTP ${res.status}`);
    return res;
  };
  /** Every page of a list endpoint, by its Link rel="next". */
  async function* pages(token, url, key) {
    for (let next = url; next; ) {
      const res = await ok(await get(token, next));
      yield* (await res.json())[key] ?? [];
      next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get("link") ?? "")?.[1];
    }
  }
  return {
    async user(token) {
      const res = await get(token, `${GH}/user`);
      if (res.status === 401) return null;
      const { id, login } = await (await ok(res)).json();
      return { id, login };
    },
    async repos(token) {
      const out = new Set();
      // shortcut: every readable repo is subscribed (D2); cap or filter if a user has hundreds.
      for await (const inst of pages(
        token,
        `${GH}/user/installations?per_page=100`,
        "installations",
      ))
        for await (const r of pages(
          token,
          `${GH}/user/installations/${inst.id}/repositories?per_page=100`,
          "repositories",
        ))
          if (r.permissions?.pull && owners.has(r.full_name.split("/")[0].toLowerCase()))
            out.add(r.full_name);
      return [...out];
    },
  };
}

/**
 * The AWS side, over SDK clients and command classes passed in, so a test can check each
 * command's input with a stub `send`.
 * @param {{ sqs: { send: Function }, sts: { send: Function }, ddb: { send: Function } }} clients
 * @param {Record<string, new (input: any) => any>} C
 * @param {Record<string, string | undefined>} env
 */
export function makeAws(clients, C, env) {
  const table = env.TABLE_NAME;
  return {
    queues: {
      async ensure(suffix) {
        // Same attributes as the shared queue, so CreateQueue on an existing one is a no-op.
        const out = await clients.sqs.send(
          new C.CreateQueueCommand({
            QueueName: `${env.QUEUE_PREFIX}${suffix}`,
            Attributes: {
              MessageRetentionPeriod: "1209600",
              VisibilityTimeout: "120",
              RedrivePolicy: JSON.stringify({
                deadLetterTargetArn: env.DLQ_ARN,
                maxReceiveCount: 5,
              }),
            },
          }),
        );
        return out.QueueUrl;
      },
      async remove(queueUrl) {
        try {
          await clients.sqs.send(new C.DeleteQueueCommand({ QueueUrl: queueUrl }));
        } catch (e) {
          // Already gone: an earlier sweep stopped before it deleted the row.
          if (e?.name !== "QueueDoesNotExist") throw e;
        }
      },
    },
    sts: {
      async assume(userId) {
        const { Credentials: c } = await clients.sts.send(
          new C.AssumeRoleCommand({
            RoleArn: env.POLLER_ROLE_ARN,
            RoleSessionName: `werkmeister-ingest-${userId}`,
            DurationSeconds: 3600,
            Tags: [{ Key: "gh_user_id", Value: userId }],
          }),
        );
        return {
          accessKeyId: c.AccessKeyId,
          secretAccessKey: c.SecretAccessKey,
          sessionToken: c.SessionToken,
          expiration: c.Expiration,
        };
      },
    },
    subs: {
      async list(member) {
        const out = await clients.ddb.send(
          new C.QueryCommand({
            TableName: table,
            IndexName: "byUser",
            KeyConditionExpression: "user_id = :u",
            ExpressionAttributeValues: { ":u": { S: member } },
          }),
        );
        return (out.Items ?? []).map((i) => i.repo.S);
      },
      async machines(marker) {
        const out = await clients.ddb.send(
          new C.QueryCommand({
            TableName: table,
            KeyConditionExpression: "repo = :r",
            ExpressionAttributeValues: { ":r": { S: marker } },
            // The caller's last_seen was just written: an older copy would sweep its own queue.
            ConsistentRead: true,
          }),
        );
        return (out.Items ?? []).map((i) => ({
          user_id: i.user_id.S,
          queue_url: i.queue_url.S,
          last_seen: Number(i.last_seen.N),
        }));
      },
      async put({ repo, user_id, queue_url, expires_at, last_seen }) {
        await clients.ddb.send(
          new C.PutItemCommand({
            TableName: table,
            Item: {
              repo: { S: repo },
              user_id: { S: user_id },
              queue_url: { S: queue_url },
              ...(expires_at && { expires_at: { N: String(expires_at) } }),
              ...(last_seen && { last_seen: { N: String(last_seen) } }),
            },
          }),
        );
      },
      async del(repo, member) {
        await clients.ddb.send(
          new C.DeleteItemCommand({
            TableName: table,
            Key: { repo: { S: repo }, user_id: { S: member } },
          }),
        );
      },
    },
  };
}

/** @type {ReturnType<typeof makeBroker> | undefined} */
let live;
export async function handler(event) {
  if (!live) {
    // The Lambda Node.js runtime ships AWS SDK v3, so nothing is bundled.
    const [sqs, sts, ddb] = await Promise.all([
      import("@aws-sdk/client-sqs"),
      import("@aws-sdk/client-sts"),
      import("@aws-sdk/client-dynamodb"),
    ]);
    const env = process.env;
    live = makeBroker({
      region: env.AWS_REGION ?? "",
      github: githubApi(
        new Set((env.ALLOWED_OWNERS ?? "").toLowerCase().split(",").filter(Boolean)),
      ),
      ...makeAws(
        { sqs: new sqs.SQSClient({}), sts: new sts.STSClient({}), ddb: new ddb.DynamoDBClient({}) },
        { ...sqs, ...sts, ...ddb },
        env,
      ),
    });
  }
  return live(event);
}
