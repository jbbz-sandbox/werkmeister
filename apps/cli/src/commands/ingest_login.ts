/**
 * werkmeister machine ingest-login [--broker-url <url>] [--client-id <id>]
 *
 * Sign this machine in to a shared github-ingest stack through the GitHub App's device flow
 * (SW-1382). Stores the refresh token in secrets.env, never an AWS key pair.
 */

import { randomUUID } from "node:crypto";
import { loadConfig } from "werkmeister-core/config";
import {
  BrokerError,
  brokerSession,
  deviceLogin,
  INGEST_MACHINE_ID,
  INGEST_REFRESH_TOKEN,
  isHttpsUrl,
} from "werkmeister-core/github_ingest";
import {
  INGEST_SECRET_KEYS,
  removeSecret,
  save,
  writeSecret,
} from "werkmeister-core/global_config";
import { error } from "../lib/config.js";

/** Execute the ``werkmeister machine ingest-login`` command. */
export async function run(args: Record<string, unknown>): Promise<void> {
  // Not load(): it returns {} for a config.yaml that doesn't parse, and save() would then
  // write back a file holding only github_ingest.
  let cfg: ReturnType<typeof loadConfig>;
  try {
    cfg = loadConfig();
  } catch (e) {
    error(`Could not read config.yaml, nothing changed: ${(e as Error).message}`);
    process.exit(1);
  }
  const block = (cfg.github_ingest ?? {}) as Record<string, unknown>;
  const brokerUrl = String(args.broker_url || block.broker_url || "").trim();
  const clientId = String(args.client_id || block.client_id || "").trim();
  if (!brokerUrl || !clientId) {
    error(
      "Need the broker URL and the App's client ID: werkmeister machine ingest-login " +
        "--broker-url <url> --client-id <id> (from the stack's owner).",
    );
    process.exit(1);
  }
  // The GitHub token is sent to this URL, so never over plain http.
  if (!isHttpsUrl(brokerUrl)) {
    error(`The broker URL must start with https://: ${brokerUrl}`);
    process.exit(1);
  }

  let tokens: { accessToken: string; refreshToken: string };
  try {
    tokens = await deviceLogin({
      clientId,
      onCode: ({ userCode, verificationUri }) =>
        console.log(`Open ${verificationUri} and enter ${userCode}`),
    });
  } catch (e) {
    error(`GitHub sign-in failed: ${(e as Error).message}`);
    process.exit(1);
  }
  if (!tokens.refreshToken) {
    error("GitHub gave no refresh token: turn on user token expiration in the App's settings.");
    process.exit(1);
  }
  // A new id at every sign-in: a ~/.werkmeister copied from another machine holds that machine's id.
  const machine = randomUUID();
  let queueUrl: string;
  try {
    queueUrl = (await brokerSession(brokerUrl, tokens.accessToken, machine)).queueUrl;
  } catch (e) {
    if (e instanceof BrokerError && e.status === 403)
      error(
        `${e.login ?? "This GitHub user"} is not on the stack's allowlist (AllowedUserIds): ask its owner.`,
      );
    else error(`The broker check failed: ${(e as Error).message}`);
    process.exit(1);
  }

  // Only now, once the broker accepted this machine: broker_url switches the daemon to the
  // broker on its next restart, so it must never be saved for a sign-in that can't work.
  writeSecret(INGEST_REFRESH_TOKEN, tokens.refreshToken);
  writeSecret(INGEST_MACHINE_ID, machine);
  if (args.broker_url || args.client_id) {
    cfg.github_ingest = { ...block, broker_url: brokerUrl, client_id: clientId };
    save(cfg);
  }
  for (const name of Object.values(INGEST_SECRET_KEYS)) removeSecret(name);
  console.log(
    `Signed in; events arrive on ${queueUrl.split("/").at(-1)}. Run werkmeister daemon restart.`,
  );
}
