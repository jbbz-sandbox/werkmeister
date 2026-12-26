import { createHmac, timingSafeEqual } from "node:crypto";

export const FORWARD = new Set([
  "check_run",
  "workflow_run",
  "pull_request",
  "pull_request_review",
  "pull_request_review_comment",
  "issue_comment",
]);

const SIG = /^sha256=[0-9a-f]{64}$/;

/** @param {{ full_name?: unknown }[] | undefined} list */
const names = (list) => (list ?? []).map((r) => r?.full_name).filter((n) => typeof n === "string");

/**
 * SW-1382: App events that take access away. They drop subscription rows at once instead of
 * waiting for the user's next broker session, and are never forwarded.
 * @returns {((payload: any, deps: Deps) => Promise<void>) | undefined}
 */
function accessLoss(type, action) {
  if (type === "installation" && (action === "deleted" || action === "suspend"))
    // shortcut: a payload with no `repositories` drops nothing; the next session and expires_at catch up.
    return (p, d) => d.dropRepos(names(p.repositories));
  if (type === "installation_repositories" && action === "removed")
    return (p, d) => d.dropRepos(names(p.repositories_removed));
  if (type === "github_app_authorization" && action === "revoked")
    return async (p, d) => {
      if (p.sender?.id != null) await d.dropUser(String(p.sender.id));
    };
  return undefined;
}

/**
 * @typedef {{
 *   secret: string | undefined,
 *   send?: ((body: string) => Promise<void>) | null,
 *   subscribers?: (repo: string) => Promise<{ user_id: string, queue_url: string }[]>,
 *   sendTo?: (queueUrl: string, body: string) => Promise<void>,
 *   dropRepos?: (repos: string[]) => Promise<void>,
 *   dropUser?: (userId: string) => Promise<void>,
 * }} Deps
 */

/**
 * `send` is the single-user queue, kept until every machine uses the broker (SW-1382 D8);
 * each event also goes to the queue of every user subscribed to its repo.
 * @param {Deps} deps
 * @returns {(event: { body?: string, isBase64Encoded?: boolean, headers?: Record<string, string> }) => Promise<{ statusCode: number }>}
 */
export function makeHandler(deps) {
  const { secret, send = null } = deps;
  const subscribers = deps.subscribers ?? (async () => []);
  const sendTo = deps.sendTo ?? (async () => {});
  const d = {
    dropRepos: deps.dropRepos ?? (async () => {}),
    dropUser: deps.dropUser ?? (async () => {}),
  };
  return async (event) => {
    // An unset secret would make every signature check meaningless.
    if (!secret) return { statusCode: 500 };
    const headers = event.headers ?? {};
    const raw = Buffer.from(event.body ?? "", event.isBase64Encoded ? "base64" : "utf8");
    const sig = headers["x-hub-signature-256"] ?? "";
    if (!SIG.test(sig)) return { statusCode: 401 };
    const expected = Buffer.from(
      `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`,
    );
    if (!timingSafeEqual(Buffer.from(sig), expected)) return { statusCode: 401 };

    const type = headers["x-github-event"] ?? "";
    let payload;
    try {
      payload = JSON.parse(raw.toString("utf8"));
    } catch {
      return { statusCode: FORWARD.has(type) ? 400 : 204 };
    }
    const drop = accessLoss(type, payload?.action);
    if (drop) {
      try {
        await drop(payload, d);
      } catch (e) {
        console.error(`unsubscribe failed: ${e instanceof Error ? e.message : e}`);
        return { statusCode: 500 };
      }
      return { statusCode: 204 };
    }
    if (!FORWARD.has(type)) return { statusCode: 204 };
    const repo = payload?.repository?.full_name;
    if (typeof repo !== "string") return { statusCode: 204 };
    // The payload stays in GitHub: it can pass SQS's 256 KB limit, and the daemon re-reads with gh.
    const body = JSON.stringify({
      delivery: headers["x-github-delivery"] ?? "",
      event: type,
      action: payload.action ?? null,
      repo,
    });
    /** @type {[string, () => Promise<void>][]} */
    const targets = send ? [["the shared queue", () => send(body)]] : [];
    try {
      for (const row of await subscribers(repo))
        targets.push([row.queue_url, () => sendTo(row.queue_url, body)]);
    } catch (e) {
      console.error(`subscriber lookup failed: ${e instanceof Error ? e.message : e}`);
      return { statusCode: 500 };
    }
    if (!targets.length) return { statusCode: 204 };
    const results = await Promise.allSettled(targets.map(([, go]) => go()));
    let failed = false;
    results.forEach((r, i) => {
      if (r.status === "fulfilled") return;
      failed = true;
      const why = r.reason instanceof Error ? r.reason.message : r.reason;
      console.error(`send failed: ${targets[i][0]}: ${why}`);
    });
    // 500 marks the delivery failed for a manual redeliver (GitHub does not retry); the daemon dedups by delivery id.
    return { statusCode: failed ? 500 : 202 };
  };
}

/**
 * The Subscriptions table, over a DynamoDB client and command classes passed in, so a test can
 * check each command's input with a stub `send`.
 * @param {{ send: Function }} ddb
 * @param {Record<string, new (input: any) => any>} C
 * @param {string | undefined} table
 * @param {() => number} [now]
 */
export function makeSubs(ddb, C, table, now = Date.now) {
  /** Every row where `key` is `value`; `index` picks the byUser index. */
  async function rowsWhere(key, value, index) {
    const out = await ddb.send(
      new C.QueryCommand({
        TableName: table,
        IndexName: index,
        KeyConditionExpression: `${key} = :v`,
        ExpressionAttributeValues: { ":v": { S: value } },
      }),
    );
    return out.Items ?? [];
  }
  async function dropWhere(key, value, index) {
    // The "@<user id>" row stays: the broker needs it to delete the machine's queue later.
    for (const i of await rowsWhere(key, value, index))
      if (!i.repo.S.startsWith("@"))
        await ddb.send(
          new C.DeleteItemCommand({ TableName: table, Key: { repo: i.repo, user_id: i.user_id } }),
        );
  }
  return {
    /** @param {string} repo */
    async subscribers(repo) {
      const out = await ddb.send(
        new C.QueryCommand({
          TableName: table,
          KeyConditionExpression: "repo = :r",
          // TTL deletes a day or two late, so expired rows are filtered here too.
          FilterExpression: "expires_at > :now",
          ExpressionAttributeValues: {
            ":r": { S: repo },
            ":now": { N: String(Math.floor(now() / 1000)) },
          },
        }),
      );
      return (out.Items ?? []).map((i) => ({ user_id: i.user_id.S, queue_url: i.queue_url.S }));
    },
    /** @param {string[]} repos */
    async dropRepos(repos) {
      for (const r of repos) await dropWhere("repo", r);
    },
    /** Each machine's rows, and the plain ones of a client from before SW-1554. @param {string} userId */
    async dropUser(userId) {
      const machines = (await rowsWhere("repo", `@${userId}`)).map((i) => i.user_id.S);
      for (const member of new Set([userId, ...machines]))
        await dropWhere("user_id", member, "byUser");
    },
  };
}

/** @type {ReturnType<typeof makeHandler> | undefined} */
let live;
export async function handler(event) {
  if (!live) {
    // The Lambda Node.js runtime ships AWS SDK v3, so nothing is bundled.
    const [sqs, ddb] = await Promise.all([
      import("@aws-sdk/client-sqs"),
      import("@aws-sdk/client-dynamodb"),
    ]);
    const client = new sqs.SQSClient({});
    const sendTo = async (queueUrl, body) => {
      await client.send(new sqs.SendMessageCommand({ QueueUrl: queueUrl, MessageBody: body }));
    };
    const shared = process.env.QUEUE_URL;
    live = makeHandler({
      secret: process.env.WEBHOOK_SECRET,
      send: shared ? (body) => sendTo(shared, body) : null,
      sendTo,
      ...makeSubs(new ddb.DynamoDBClient({}), ddb, process.env.TABLE_NAME),
    });
  }
  return live(event);
}
