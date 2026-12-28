import {
  type BrokerSession,
  type GithubIngestConfig,
  parseIngestMessage,
} from "werkmeister-core/github_ingest";

/** One event off a transport: its raw body, and `ack` to tell the transport it was handled. */
export interface SourceMessage {
  body: string;
  ack: () => Promise<void>;
}

/**
 * SW-879: where PR events come from (SQS today; smee.io or Pub/Sub later). `receive` waits for
 * the next batch (may return []); an un-acked message must come back later, so a failed pass retries.
 */
export interface EventSource {
  receive: () => Promise<SourceMessage[]>;
}

export interface IngestDeps {
  watch: (opts: { desktop: false; repo: string }) => Promise<{ lines: string[] }>;
  track: <T>(work: () => Promise<T>) => Promise<T>;
  log: (msg: string) => void;
  sleep?: (ms: number) => Promise<void>;
  /** SW-1031: a repo's PRs changed; told as soon as the event is received, before any pass. */
  changed?: (repo: string) => void;
  /** Told each time `receiving()` changes. */
  onReceiving?: (on: boolean) => void;
}

const SEEN_MAX = 1000;
const BACKOFF_MIN_MS = 5_000;
const BACKOFF_MAX_MS = 300_000;

/** Events of one repo that one pass will answer. */
interface Waiting {
  msgs: SourceMessage[];
  ids: Set<string>;
  label: string;
}

/**
 * The passes behind the receive loop, one at a time (SW-1031): one can last a whole agent turn, and
 * the events behind it still have cards to move. A message held that long is redelivered, and after
 * 5 receives SQS dead-letters its copy; the one in hand is still handled.
 */
function passQueue(deps: IngestDeps, stopped: () => boolean) {
  const seen = new Map<string, true>();
  const remember = (id: string) => {
    seen.set(id, true);
    if (seen.size > SEEN_MAX) seen.delete(seen.keys().next().value as string);
  };
  const waiting = new Map<string, Waiting>();
  /** The delivery ids the running pass answers; null when none runs. */
  let inPass: Set<string> | null = null;

  const pass = async (repo: string, g: Waiting) => {
    try {
      const r = await deps.track(() => deps.watch({ desktop: false, repo }));
      // Every line: SW-272's "desktop pass owed" is never the first (SW-1245).
      for (const line of r.lines.length ? r.lines : ["pass ran"])
        deps.log(`github ingest: ${g.label}: ${line}`);
      for (const id of g.ids) remember(id);
      // A copy whose ack fails comes back, is seen and acked then.
      for (const m of g.msgs) await m.ack().catch(() => {});
    } catch (e) {
      deps.log(
        `github ingest: ${g.label}: pass failed, left for redelivery: ${(e as Error).message}`,
      );
    }
  };
  const run = async () => {
    if (inPass) return;
    for (const [repo, g] of waiting) {
      if (stopped()) break;
      waiting.delete(repo);
      inPass = g.ids;
      await pass(repo, g);
    }
    inPass = null;
  };

  /** Files one message under its repo; returns that repo when the event is a new one. */
  const file = async (m: SourceMessage): Promise<string | null> => {
    const msg = parseIngestMessage(m.body);
    if (!msg) deps.log(`github ingest: dropped a malformed message: ${m.body.slice(0, 200)}`);
    if (!msg || seen.has(msg.delivery)) {
      await m.ack().catch(() => {});
      return null;
    }
    // Its pass is running and acks the first copy; if that fails, this one comes back and is seen.
    if (inPass?.has(msg.delivery)) return null;
    const repo = msg.repo.toLowerCase();
    const group: Waiting = waiting.get(repo) ?? {
      msgs: [],
      ids: new Set(),
      label: `${msg.event}/${msg.action ?? "-"} on ${msg.repo} (${msg.delivery})`,
    };
    const known = group.ids.has(msg.delivery);
    group.msgs.push(m);
    group.ids.add(msg.delivery);
    waiting.set(repo, group);
    return known ? null : repo;
  };
  return { file, run };
}

/**
 * SW-583: pull GitHub events off `source` and run one `pr watch` pass per repo they name.
 * A message is acked only after its pass returns, so a throw leaves it for redelivery;
 * delivery ids are remembered so a redelivery runs no second pass.
 */
export function startGithubIngest(
  source: EventSource,
  deps: IngestDeps,
): {
  stop(): void;
  /** Whether the last poll succeeded; false until the first one returns. */
  receiving(): boolean;
} {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref()));
  let stopped = false;
  let backoff = 0;
  let receiving = false;
  const setReceiving = (on: boolean) => {
    if (on === receiving) return;
    receiving = on;
    deps.onReceiving?.(on);
  };
  const passes = passQueue(deps, () => stopped);

  void (async () => {
    while (!stopped) {
      let batch: SourceMessage[];
      try {
        batch = await source.receive();
        backoff = 0;
        setReceiving(true);
      } catch (e) {
        setReceiving(false);
        // Retrying can't fix a sign-in GitHub refused; the 10-minute pr watch schedule carries on.
        if ((e as Error).name === "IngestSignInExpired") {
          deps.log("github ingest: sign-in expired; run werkmeister machine ingest-login");
          return;
        }
        backoff = Math.min(backoff ? backoff * 2 : BACKOFF_MIN_MS, BACKOFF_MAX_MS);
        deps.log(
          `github ingest: receive failed: ${(e as Error).message}; retry in ${backoff / 1000}s`,
        );
        await sleep(backoff);
        continue;
      }
      const repos = new Set<string>();
      for (const m of batch) {
        const repo = await passes.file(m);
        if (repo) repos.add(repo);
      }
      for (const repo of repos) deps.changed?.(repo);
      void passes.run();
    }
  })();

  return {
    stop() {
      stopped = true;
    },
    receiving: () => receiving && !stopped,
  };
}

// Method syntax on purpose: its parameter is checked bivariantly, so the SDK's SQSClient fits.
type SqsClient = {
  send(command: object): Promise<{ Messages?: { Body?: string; ReceiptHandle?: string }[] }>;
};

/** One 20 s long poll of up to 10 on `queueUrl`; each message's ack deletes it. */
async function receiveFrom(
  sqs: SqsClient,
  queueUrl: string,
  C: typeof import("@aws-sdk/client-sqs"),
): Promise<SourceMessage[]> {
  const { Messages = [] } = await sqs.send(
    new C.ReceiveMessageCommand({
      QueueUrl: queueUrl,
      WaitTimeSeconds: 20,
      MaxNumberOfMessages: 10,
    }),
  );
  return Messages.flatMap(({ Body, ReceiptHandle }) =>
    ReceiptHandle
      ? [
          {
            body: Body ?? "",
            ack: async () => {
              await sqs.send(new C.DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle }));
            },
          },
        ]
      : [],
  );
}

/** The SQS {@link EventSource}: 20 s long polls, ack deletes. The SDK loads only when ingest is configured. */
export async function sqsSource(cfg: GithubIngestConfig, client?: SqsClient): Promise<EventSource> {
  const C = await import("@aws-sdk/client-sqs");
  const sqs =
    client ??
    new C.SQSClient({
      region: cfg.region,
      credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
    });
  return { receive: () => receiveFrom(sqs, cfg.queueUrl, C) };
}

/**
 * SW-1382: the broker mode. The queue, region and 1-hour keys come from the broker session;
 * the SDK calls `credentials` again as the keys near expiry.
 */
export async function sqsBrokerSource(
  sessions: { current(): Promise<BrokerSession> },
  client?: SqsClient,
): Promise<EventSource> {
  const C = await import("@aws-sdk/client-sqs");
  let sqs = client;
  return {
    receive: async () => {
      const s = await sessions.current();
      const c = (sqs ??= new C.SQSClient({
        region: s.region,
        credentials: async () => (await sessions.current()).credentials,
      }));
      return receiveFrom(c, s.queueUrl, C);
    },
  };
}
