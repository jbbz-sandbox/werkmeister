// SW-1382: POST /session trades a GitHub App user token (ghu_) for 1-hour keys that reach only
// the caller's own queue. The token is the trust boundary: GitHub says who the caller is.

const DAY_S = 86400;
const GH = "https://api.github.com";

/**
 * @typedef {{ accessKeyId: string, secretAccessKey: string, sessionToken: string, expiration: Date }} Keys
 * @typedef {{
 *   allowed: Set<string>,
 *   region: string,
 *   github: { user(token: string): Promise<{ id: number, login: string } | null>, repos(token: string): Promise<string[]> },
 *   subs: { list(userId: string): Promise<string[]>, put(row: { repo: string, user_id: string, queue_url: string, expires_at: number }): Promise<void>, del(repo: string, userId: string): Promise<void> },
 *   queues: { ensure(userId: string): Promise<string> },
 *   sts: { assume(userId: string): Promise<Keys> },
 *   now?: () => number,
 * }} BrokerDeps
 */

const json = (statusCode, body) => ({
  statusCode,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

/** @param {BrokerDeps} deps */
export function makeBroker(deps) {
  const now = deps.now ?? Date.now;
  return async (event) => {
    const http = event.requestContext?.http ?? {};
    if (http.method !== "POST" || (event.rawPath ?? http.path) !== "/session")
      return json(404, { error: "not found" });
    const auth = event.headers?.authorization ?? "";
    const token = /^Bearer (\S+)$/.exec(auth)?.[1];
    if (!token) return json(401, { error: "missing bearer token" });
    try {
      const user = await deps.github.user(token);
      if (!user) return json(401, { error: "github rejected the token" });
      const id = String(user.id);
      if (!deps.allowed.has(id)) return json(403, { error: "not allowed", login: user.login });

      const repos = await deps.github.repos(token);
      const queueUrl = await deps.queues.ensure(id);
      const expires_at = Math.floor(now() / 1000) + DAY_S;
      for (const repo of repos)
        await deps.subs.put({ repo, user_id: id, queue_url: queueUrl, expires_at });
      const current = new Set(repos);
      // Rows for repos the user can no longer read go now, not at their expires_at.
      for (const repo of await deps.subs.list(id))
        if (!current.has(repo)) await deps.subs.del(repo, id);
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

/** @param {typeof fetch} f */
export function githubApi(f = fetch) {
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
          if (r.permissions?.pull) out.add(r.full_name);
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
      async ensure(userId) {
        // Same attributes as the shared queue, so CreateQueue on an existing one is a no-op.
        const out = await clients.sqs.send(
          new C.CreateQueueCommand({
            QueueName: `${env.QUEUE_PREFIX}${userId}`,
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
      async list(userId) {
        const out = await clients.ddb.send(
          new C.QueryCommand({
            TableName: table,
            IndexName: "byUser",
            KeyConditionExpression: "user_id = :u",
            ExpressionAttributeValues: { ":u": { S: userId } },
          }),
        );
        return (out.Items ?? []).map((i) => i.repo.S);
      },
      async put({ repo, user_id, queue_url, expires_at }) {
        await clients.ddb.send(
          new C.PutItemCommand({
            TableName: table,
            Item: {
              repo: { S: repo },
              user_id: { S: user_id },
              queue_url: { S: queue_url },
              expires_at: { N: String(expires_at) },
            },
          }),
        );
      },
      async del(repo, userId) {
        await clients.ddb.send(
          new C.DeleteItemCommand({
            TableName: table,
            Key: { repo: { S: repo }, user_id: { S: userId } },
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
      allowed: new Set((env.ALLOWED_USER_IDS ?? "").split(",").filter(Boolean)),
      region: env.AWS_REGION ?? "",
      github: githubApi(),
      ...makeAws(
        { sqs: new sqs.SQSClient({}), sts: new sts.STSClient({}), ddb: new ddb.DynamoDBClient({}) },
        { ...sqs, ...sts, ...ddb },
        env,
      ),
    });
  }
  return live(event);
}
