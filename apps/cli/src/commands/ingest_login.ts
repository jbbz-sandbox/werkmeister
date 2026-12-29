/**
 * werkmeister machine ingest-login [--broker-url <url>] [--client-id <id>]
 *
 * Sign this machine in to a shared github-ingest stack through the GitHub App's device flow
 * (SW-1382). Stores the refresh token in secrets.env, never an AWS key pair. `machine setup`
 * offers the same sign-in through offerSignIn (SW-1454).
 */

import { randomUUID } from "node:crypto";
import { loadConfig } from "werkmeister-core/config";
import {
  BrokerError,
  brokerSession,
  deviceLogin,
  githubIngestBrokerConfig,
  INGEST_MACHINE_ID,
  INGEST_REFRESH_TOKEN,
  isHttpsUrl,
  registryBrokers,
} from "werkmeister-core/github_ingest";
import {
  INGEST_SECRET_KEYS,
  removeSecret,
  save,
  writeSecret,
} from "werkmeister-core/global_config";
import { getSecretsPath, loadSecrets } from "werkmeister-core/secrets";
import { MCP, start } from "werkmeister-core/web_servers";
import { error, info, warn } from "../lib/config.js";
import { confirm } from "../lib/wizard.js";

/** The flags, then config.yaml, then the registry; throws when none names a usable broker. */
function chooseBroker(
  args: Record<string, unknown>,
  block: Record<string, unknown>,
): { brokerUrl: string; clientId: string } {
  const brokerUrl = String(args.broker_url || block.broker_url || "").trim();
  const clientId = String(args.client_id || block.client_id || "").trim();
  // Only with neither value: a broker URL never pairs with another stack's client ID.
  if (!brokerUrl && !clientId) {
    const known = registryBrokers();
    if (known.length > 1)
      throw new Error(
        `${known.map((b) => b.repo).join(" and ")} name different brokers: pass --broker-url and --client-id.`,
      );
    if (known[0]) {
      // The GitHub token goes there, and any cloned repo can name a broker.
      info(`Signing in to broker ${new URL(known[0].brokerUrl).host}, from ${known[0].repo}.`);
      return known[0];
    }
  }
  if (!brokerUrl || !clientId)
    throw new Error(
      "Need the broker URL and the App's client ID: werkmeister machine ingest-login " +
        "--broker-url <url> --client-id <id> (from the stack's owner).",
    );
  // The GitHub token is sent to this URL, so never over plain http.
  if (!isHttpsUrl(brokerUrl))
    throw new Error(`The broker URL must start with https://: ${brokerUrl}`);
  return { brokerUrl, clientId };
}

/** The whole sign-in; returns the queue's name. Throws with nothing saved unless the broker accepts. */
async function signIn(args: Record<string, unknown>): Promise<string> {
  // Not load(): it returns {} for a config.yaml that doesn't parse, and save() would then
  // write back a file holding only github_ingest.
  let cfg: ReturnType<typeof loadConfig>;
  try {
    cfg = loadConfig();
  } catch (e) {
    throw new Error(`Could not read config.yaml, nothing changed: ${(e as Error).message}`);
  }
  const block = (cfg.github_ingest ?? {}) as Record<string, unknown>;
  const { brokerUrl, clientId } = chooseBroker(args, block);

  let tokens: { accessToken: string; refreshToken: string };
  try {
    tokens = await deviceLogin({
      clientId,
      onCode: ({ userCode, verificationUri }) =>
        console.log(`Open ${verificationUri} and enter ${userCode}`),
    });
  } catch (e) {
    throw new Error(`GitHub sign-in failed: ${(e as Error).message}`);
  }
  if (!tokens.refreshToken)
    throw new Error(
      "GitHub gave no refresh token: turn on user token expiration in the App's settings.",
    );
  // A new id at every sign-in: a ~/.werkmeister copied from another machine holds that machine's id.
  const machine = randomUUID();
  let queueUrl: string;
  try {
    queueUrl = (await brokerSession(brokerUrl, tokens.accessToken, machine)).queueUrl;
  } catch (e) {
    if (e instanceof BrokerError && e.status === 403)
      throw new Error(
        `${e.login ?? "This GitHub user"} can't read any repo this stack serves: accept the GitHub ` +
          "invite (or ask the stack's owner for one), then run it again.",
      );
    throw new Error(`The broker check failed: ${(e as Error).message}`);
  }

  // Only now, once the broker accepted this machine: broker_url switches the daemon to the
  // broker on its next restart, so it must never be saved for a sign-in that can't work.
  writeSecret(INGEST_REFRESH_TOKEN, tokens.refreshToken);
  writeSecret(INGEST_MACHINE_ID, machine);
  // The daemon reads config.yaml only, so a broker taken from the registry is saved there too.
  if (block.broker_url !== brokerUrl || block.client_id !== clientId) {
    cfg.github_ingest = { ...block, broker_url: brokerUrl, client_id: clientId };
    save(cfg);
  }
  for (const name of Object.values(INGEST_SECRET_KEYS)) removeSecret(name);
  return queueUrl.split("/").at(-1) ?? queueUrl;
}

/** Execute the ``werkmeister machine ingest-login`` command. */
export async function run(args: Record<string, unknown>): Promise<void> {
  try {
    console.log(
      `Signed in; events arrive on ${await signIn(args)}. Run werkmeister daemon restart.`,
    );
  } catch (e) {
    error((e as Error).message);
    process.exit(1);
  }
}

/**
 * `machine setup`'s last step: offer the sign-in when a broker is known and this machine has none.
 * Never throws: setup is complete without it.
 */
export async function offerSignIn(interactive: boolean, restartDaemon: boolean): Promise<void> {
  if (loadSecrets(getSecretsPath())[INGEST_REFRESH_TOKEN]) return;
  const own = githubIngestBrokerConfig();
  const brokers = own ? [{ ...own, repo: "config.yaml" }] : registryBrokers();
  if (!brokers.length) return;
  const later =
    "GitHub push events: not signed in. Run werkmeister machine ingest-login in a terminal.";
  if (!interactive || brokers.length > 1) return info(later);
  const [{ brokerUrl, clientId, repo }] = brokers;
  // Names where the GitHub token goes, and who says so: any cloned repo can name a broker.
  const question = `Sign in to GitHub push events? (broker ${new URL(brokerUrl).host}, from ${repo})`;
  if (!(await confirm(question, false))) return warn(later);
  try {
    // Exactly the broker the question named, whatever a half-filled config.yaml says.
    const queue = await signIn({ broker_url: brokerUrl, client_id: clientId });
    info(`Signed in; events arrive on ${queue}.`);
  } catch (e) {
    warn((e as Error).message);
    return warn(later);
  }
  if (!restartDaemon) return info("Run werkmeister daemon restart to start receiving them.");
  // Not restart(): it drops start's false, which is how a failed launchctl or systemctl shows.
  const ok = await start(MCP, false, true).catch((e: Error) => {
    warn(e.message);
    return false;
  });
  if (!ok) warn("Run werkmeister daemon restart: the daemon did not restart here.");
}
