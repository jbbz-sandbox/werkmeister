import { randomUUID } from "node:crypto";
import { loadConfig, loadReposConfig } from "./config.js";
import { INGEST_SECRET_KEYS, writeSecret } from "./global_config.js";
import { getSecretsPath, loadSecrets } from "./secrets.js";

/** The daemon's SQS consumer settings: the `github_ingest:` block of ~/.werkmeister/config.yaml (SW-583). */
export interface GithubIngestConfig {
  queueUrl: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/** What the Lambda puts on the queue: the payload itself stays in GitHub, the daemon re-reads with `gh`. */
export interface IngestMessage {
  delivery: string;
  event: string;
  action: string | null;
  repo: string;
}

/**
 * Null (ingest off) without a `queue_url` or with any field empty. The key pair comes from
 * secrets.env, then config.yaml until `machine config --write` moves it (SW-759). Never shell
 * `AWS_*` keys: they could pair with these or widen the receive/delete-only user's rights.
 */
export function githubIngestConfig(): GithubIngestConfig | null {
  let block: Record<string, unknown>;
  try {
    block = (loadConfig()["github_ingest"] ?? {}) as Record<string, unknown>;
  } catch {
    return null;
  }
  const queueUrl = String(block.queue_url ?? "").trim();
  if (!queueUrl) return null;
  const secrets = loadSecrets(getSecretsPath());
  const key = (k: keyof typeof INGEST_SECRET_KEYS) =>
    String(secrets[INGEST_SECRET_KEYS[k]] || (block[k] ?? "")).trim();
  const cfg = {
    queueUrl,
    region: String(block.region ?? "").trim(),
    accessKeyId: key("access_key_id"),
    secretAccessKey: key("secret_access_key"),
  };
  return Object.values(cfg).every(Boolean) ? cfg : null;
}

export function parseIngestMessage(body: string): IngestMessage | null {
  try {
    const m = JSON.parse(body);
    if (typeof m?.delivery !== "string" || !m.delivery) return null;
    if (typeof m.repo !== "string" || !m.repo) return null;
    return {
      delivery: m.delivery,
      event: String(m.event ?? ""),
      action: typeof m.action === "string" ? m.action : null,
      repo: m.repo,
    };
  } catch {
    return null;
  }
}

// SW-1382: sign in with the GitHub App's device flow and trade the user token at the broker
// for 1-hour keys on the user's own queues. Tokens and device codes are never logged.

/** secrets.env name of the App user's refresh token (`ghr_…`); it never belongs in config.yaml. */
export const INGEST_REFRESH_TOKEN = "GITHUB_INGEST_REFRESH_TOKEN";
/** secrets.env name of the UUID the broker names this machine's queue after (SW-1554); not a secret. */
export const INGEST_MACHINE_ID = "GITHUB_INGEST_MACHINE_ID";

const GITHUB = "https://github.com";
const EARLY_MS = 5 * 60_000;

/** The broker mode: `github_ingest.broker_url` (https only: the GitHub token is sent there) and `client_id`. */
export function githubIngestBrokerConfig(): { brokerUrl: string; clientId: string } | null {
  let block: Record<string, unknown>;
  try {
    block = (loadConfig()["github_ingest"] ?? {}) as Record<string, unknown>;
  } catch {
    return null;
  }
  const brokerUrl = String(block.broker_url ?? "").trim();
  const clientId = String(block.client_id ?? "").trim();
  return isHttpsUrl(brokerUrl) && clientId ? { brokerUrl, clientId } : null;
}

/** Each distinct broker the registry names (`repo.github_ingest` in a repo's fragment), with the first repo naming it. */
export function registryBrokers(): { repo: string; brokerUrl: string; clientId: string }[] {
  const out = new Map<string, { repo: string; brokerUrl: string; clientId: string }>();
  for (const [repo, entry] of Object.entries(loadReposConfig())) {
    const brokerUrl = String(entry?.github_ingest?.broker_url ?? "").trim();
    const clientId = String(entry?.github_ingest?.client_id ?? "").trim();
    if (!isHttpsUrl(brokerUrl) || !clientId) continue;
    // With or without the trailing slash is one broker, as in brokerSession.
    const key = `${new URL(brokerUrl.replace(/\/*$/, "/")).href} ${clientId}`;
    if (!out.has(key)) out.set(key, { repo, brokerUrl, clientId });
  }
  return [...out.values()];
}

export function isHttpsUrl(s: string): boolean {
  try {
    return new URL(s).protocol === "https:";
  } catch {
    return false;
  }
}

/** GitHub no longer accepts the stored sign-in: the person must run `machine ingest-login` again. */
export class IngestSignInExpired extends Error {
  override name = "IngestSignInExpired";
}

/** A non-200 from the broker: 403 means the user can read no repo the stack serves. */
export class BrokerError extends Error {
  override name = "BrokerError";
  constructor(
    readonly status: number,
    readonly login?: string,
  ) {
    super(`broker answered HTTP ${status}`);
  }
}

export interface BrokerSession {
  queueUrl: string;
  region: string;
  credentials: {
    accessKeyId: string;
    secretAccessKey: string;
    sessionToken: string;
    expiration: Date;
  };
}

interface UserToken {
  accessToken: string;
  refreshToken: string;
  /** epoch ms; Infinity when the App's tokens don't expire */
  expiresAt: number;
}

async function tokenRequest(
  f: typeof fetch,
  params: Record<string, string>,
): Promise<Record<string, unknown>> {
  const res = await f(`${GITHUB}/login/oauth/access_token`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(params),
  });
  if (!res.ok) throw new Error(`GitHub sign-in: HTTP ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

function userToken(r: Record<string, unknown>, now: number): UserToken {
  const expiresIn = Number(r.expires_in);
  return {
    accessToken: String(r.access_token),
    refreshToken: String(r.refresh_token ?? ""),
    expiresAt: expiresIn > 0 ? now + expiresIn * 1000 : Number.POSITIVE_INFINITY,
  };
}

const DEVICE_ERRORS: Record<string, string> = {
  expired_token: "the code expired; run it again",
  token_expired: "the code expired; run it again",
  access_denied: "sign-in cancelled",
  device_flow_disabled: "turn on Device Flow in the GitHub App's settings",
};

/** The device flow: show the code, then poll no faster than GitHub's `interval` until the person enters it. */
export async function deviceLogin(o: {
  clientId: string;
  onCode: (c: { userCode: string; verificationUri: string }) => void;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}): Promise<{ accessToken: string; refreshToken: string }> {
  const f = o.fetch ?? fetch;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const res = await f(`${GITHUB}/login/device/code`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ client_id: o.clientId }),
  });
  if (!res.ok) throw new Error(`GitHub device code: HTTP ${res.status}`);
  const code = (await res.json()) as Record<string, unknown>;
  if (code.error)
    throw new Error(
      DEVICE_ERRORS[String(code.error)] ?? String(code.error_description ?? code.error),
    );
  o.onCode({ userCode: String(code.user_code), verificationUri: String(code.verification_uri) });
  let interval = Number(code.interval) > 0 ? Number(code.interval) : 5;
  for (;;) {
    await sleep(interval * 1000);
    const r = await tokenRequest(f, {
      client_id: o.clientId,
      device_code: String(code.device_code),
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    });
    if (r.access_token) return userToken(r, (o.now ?? Date.now)());
    if (r.error === "authorization_pending") continue;
    if (r.error === "slow_down") {
      interval = Number(r.interval) > interval ? Number(r.interval) : interval + 5;
      continue;
    }
    throw new Error(DEVICE_ERRORS[String(r.error)] ?? String(r.error_description ?? r.error));
  }
}

/** One `POST /session` at the broker with a GitHub App user token, for this machine's own queue. */
export async function brokerSession(
  brokerUrl: string,
  accessToken: string,
  machine: string,
  f: typeof fetch = fetch,
): Promise<BrokerSession> {
  const res = await f(new URL("session", brokerUrl.endsWith("/") ? brokerUrl : `${brokerUrl}/`), {
    method: "POST",
    headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ machine }),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, any>;
  if (res.status !== 200) throw new BrokerError(res.status, body.login);
  return {
    queueUrl: String(body.queueUrl),
    region: String(body.region),
    credentials: { ...body.credentials, expiration: new Date(body.credentials.expiration) },
  };
}

/** This machine's id, made on first use: a machine signed in before SW-1554 has none yet. */
function machineId(): string {
  const stored = loadSecrets(getSecretsPath())[INGEST_MACHINE_ID];
  if (stored) return stored;
  const id = randomUUID();
  writeSecret(INGEST_MACHINE_ID, id);
  return id;
}

/**
 * The daemon's broker client. Keeps the GitHub access token and the AWS session in memory and
 * renews each 5 minutes before it expires. A refresh rotates the refresh token and kills the
 * old one, so the new one is written back before anything else uses it.
 */
export function brokerSessions(
  cfg: { brokerUrl: string; clientId: string },
  deps: {
    fetch?: typeof fetch;
    now?: () => number;
    readToken?: () => string | undefined;
    writeToken?: (t: string) => void;
  } = {},
): { current(): Promise<BrokerSession> } {
  const f = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  const readToken = deps.readToken ?? (() => loadSecrets(getSecretsPath())[INGEST_REFRESH_TOKEN]);
  const writeToken = deps.writeToken ?? ((t: string) => writeSecret(INGEST_REFRESH_TOKEN, t));
  const ask = () => brokerSession(cfg.brokerUrl, (user as UserToken).accessToken, machineId(), f);
  let user: UserToken | undefined;
  let session: BrokerSession | undefined;
  let inFlight: Promise<BrokerSession> | undefined;

  const refresh = async () => {
    // The file first: a rerun of `machine ingest-login` may have replaced the token in memory.
    const stored = (readToken() || user?.refreshToken || "").trim();
    if (!stored) throw new IngestSignInExpired("no stored sign-in");
    const r = await tokenRequest(f, {
      client_id: cfg.clientId,
      grant_type: "refresh_token",
      refresh_token: stored,
    });
    if (r.error === "bad_refresh_token")
      throw new IngestSignInExpired("GitHub rejected the refresh token");
    if (!r.access_token) throw new Error(`GitHub refresh: ${String(r.error ?? "no token")}`);
    const next = userToken(r, now());
    if (next.refreshToken) writeToken(next.refreshToken);
    user = next;
  };

  const renew = async (): Promise<BrokerSession> => {
    if (!user || user.expiresAt - EARLY_MS <= now()) await refresh();
    try {
      return await ask();
    } catch (e) {
      if (!(e instanceof BrokerError) || e.status !== 401) throw e;
    }
    // GitHub may revoke an access token early; one refresh and one retry, then give up.
    await refresh();
    try {
      return await ask();
    } catch (e) {
      if (e instanceof BrokerError && e.status === 401)
        throw new IngestSignInExpired("the broker rejected a fresh token");
      throw e;
    }
  };

  return {
    current() {
      if (session && session.credentials.expiration.getTime() - EARLY_MS > now())
        return Promise.resolve(session);
      // Concurrent callers share one renewal, so the rotated refresh token is spent once.
      inFlight ??= renew()
        .then((s) => (session = s))
        .finally(() => {
          inFlight = undefined;
        });
      return inFlight;
    },
  };
}
