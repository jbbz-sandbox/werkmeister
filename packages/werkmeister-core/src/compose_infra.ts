/**
 * The one way to spell `docker compose` for the shared infra.
 *
 * Two files: the shipped `infra/compose/shared-infra.yml` (read-only, part of
 * the npm package) and the generated `k8s-forwards.override.yml` under
 * `stateInfraRoot()`, plus `baseline.override.yml` once `connect` has written
 * it (baseline.ts). The shipped file interpolates `${WERKMEISTER_STATE_DIR}` for
 * every generated mount, so the env this returns must reach the spawn.
 *
 * A leaf module on purpose: `infra.ts`, `caddy.ts`, `k8s.ts` and `status.ts`
 * all call this, and `infra.ts` already imports `k8s.ts`, so putting it in
 * `infra.ts` would make a cycle.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type Dockerode from "dockerode";
import { parse as parseYaml } from "yaml";

import { baselineOverridePath, baselineSpecs, renderBaselineOverride } from "./baseline.js";
import { infraRoot, isFixture, loadConfig, stateInfraRoot } from "./config.js";
import { docker } from "./docker.js";
import { SandboxError } from "./errors.js";
import { insideContainer, loadIngress, redact, secretsPath } from "./global_config.js";
import {
  forwardSpecs,
  generateK8sForwards,
  overrideFilePath,
  renderK8sForwardsOverride,
} from "./k8s_forwards.js";
import { scrub } from "./logger.js";
import { run } from "./proc.js";
import { warn } from "./reporter.js";
import { loadSecrets } from "./secrets.js";

/** The secrets.env keys the k8s-forwards entrypoint reads; shared-infra.yml lists the same names (SW-1284). */
const FORWARDER_SECRETS = ["MONGO_PASSWORD", "MONGO_USER"];

/** The Compose project name for shared infra (shared-infra.yml's `name:`). */
export const INFRA_PROJECT = "w9r-infra";

/**
 * The project before SW-95. Its containers hold the container names and ports
 * 80/443 the renamed stack needs, so infra start and `down` take it down first.
 */
export const LEGACY_INFRA_PROJECT = "sandbox-infra"; // name-check: ignore

/** The k8s-forwards service's `container_name:` in shared-infra.yml. */
export const K8S_FORWARDS_CONTAINER = "w9r-k8s-forwards";

/**
 * The optional services' profiles (jaeger, redisinsight) the person turned on
 * with `infra.profiles` in config.yaml (SW-76). Anything but a list of names
 * reads as none.
 */
export function infraProfiles(): string[] {
  const infra = loadConfig().infra;
  const profiles = (infra as { profiles?: unknown } | undefined)?.profiles;
  if (!Array.isArray(profiles)) return [];
  return profiles.filter((p): p is string => typeof p === "string" && p !== "");
}

/** *overrides*: files to use in place of the generated ones, which are then neither read nor written. */
export function composeInvocation(overrides?: { forwards: string; baseline: string }): {
  argv: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
} {
  const override = overrides?.forwards ?? overrideFilePath();
  // A fresh machine's first `status`/`down` arrives before any `connect` has
  // generated the override, and `-f <missing>` is a hard error. Pure text
  // from the registry, so generating it here is cheap and cannot loop.
  if (!overrides && !fs.existsSync(override)) {
    generateK8sForwards(true);
  }
  // Only `connect` writes this one: generating it here would let a bad
  // infra.baseline entry break `status` and `down` too (SW-102).
  const baseline = overrides?.baseline ?? baselineOverridePath();
  const secrets = loadSecrets(secretsPath());
  // As env_file did: only secrets.env sets these, never the shell running compose.
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    WERKMEISTER_STATE_DIR: stateInfraRoot(),
    // The Caddyfile names the certificate read from here, so mount the same folder (SW-1643).
    WERKMEISTER_CERTS_DIR: loadIngress().certs_dir,
  };
  for (const k of FORWARDER_SECRETS) {
    if (secrets[k]) env[k] = secrets[k];
    else delete env[k];
  }
  return {
    argv: [
      "docker",
      "compose",
      "-f",
      path.join(infraRoot(), "compose", "shared-infra.yml"),
      "-f",
      override,
      ...(fs.existsSync(baseline) ? ["-f", baseline] : []),
      // `-p`, not just the file's `name:`: a workspace container's `.env`
      // exports COMPOSE_PROJECT_NAME=sandbox-<feature>, which outranks `name:` // name-check: ignore
      // and pointed every infra call at the workspace's project (#198). It and
      // the profiles go after the files, because callers read the shipped file
      // at argv[3].
      "-p",
      INFRA_PROJECT,
      ...infraProfiles().flatMap((p) => ["--profile", p]),
    ],
    env,
    // Compose v5 builds through `buildx bake`, which refuses a secret file
    // outside the working directory unless granted `--allow=fs.read`. The
    // shipped file's corp_ca secret is `${WERKMEISTER_STATE_DIR}/../corp-ca.crt`.
    cwd: path.dirname(stateInfraRoot()),
  };
}

/** A shared container as `infra connect` would create it, secret values masked. */
export interface RenderedInfraContainer {
  service: string;
  container: string;
  /** Non-empty: it starts only when one of these is on. */
  profiles: string[];
  /** null: named in the compose file, but set nowhere. */
  environment: Record<string, string | null>;
  /** `env_file:` paths. Their contents are not read. */
  envFiles: string[];
  mounts: { source: string; target: string; readOnly: boolean }[];
}

const MASK = "<redacted>";

/** The only variables whose values {@link renderSharedInfra} shows; docker needs the first three to run. */
const SHOWN_VARS = [
  "PATH",
  "HOME",
  "DOCKER_CONFIG",
  "WERKMEISTER_STATE_DIR",
  "WERKMEISTER_CERTS_DIR",
];

/**
 * Every shared container this checkout's compose files describe, those behind an off profile
 * included (SW-1314). Only `docker compose config` runs, on overrides rendered to a temp folder,
 * so no container and no generated file changes. Throws ProcError when compose fails.
 */
export function renderSharedInfra(): RenderedInfraContainer[] {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "w9r-infra-render-"));
  try {
    const overrides = {
      forwards: path.join(dir, "k8s-forwards.override.yml"),
      baseline: path.join(dir, "baseline.override.yml"),
    };
    fs.writeFileSync(overrides.forwards, renderK8sForwardsOverride(forwardSpecs()));
    // Free-form machine config, so no key name says which value is a secret: mask them all.
    const baseline = baselineSpecs().map((s) => ({
      ...s,
      environment: Object.fromEntries(Object.keys(s.environment).map((k) => [k, MASK])),
    }));
    fs.writeFileSync(overrides.baseline, renderBaselineOverride(baseline));

    const { argv, env } = composeInvocation(overrides);
    // Masked before compose runs, so no value can reach a longer string, a mount or an error message.
    // An absolute path stays one, or compose takes a mount's source for a volume name.
    // Compose's and docker's own settings are left out: a masked one would break the command.
    const masked = Object.fromEntries(
      Object.entries(env)
        .filter(([k]) => SHOWN_VARS.includes(k) || !/^(COMPOSE|DOCKER)_/.test(k))
        .map(([k, v]) => [
          k,
          v && !SHOWN_VARS.includes(k) ? (v.startsWith("/") ? `/${MASK}` : MASK) : v,
        ]),
    );
    // `config` copies env_file contents into the environment, and its --no-env-resolution is missing
    // from Compose 2.32, so drop the key instead: on every service, since `extends` can bring one in.
    const envFiles = envFilePaths(argv[3]);
    const noEnvFiles = path.join(dir, "no-env-files.override.yml");
    const resets = Object.keys(envFiles).map((s) => `  ${s}:\n    env_file: !reset []\n`);
    fs.writeFileSync(noEnvFiles, `services:\n${resets.join("")}`);
    const { stdout } = run(
      // --env-file: else compose takes values from a `.env` beside the compose file.
      [
        ...argv,
        ...["-f", noEnvFiles, "--env-file", os.devNull, "--profile", "*"],
        ...["config", "--format", "json"],
      ],
      { capture: true, check: true, timeout: 60, env: masked, cwd: dir },
    );
    const services: Record<string, ComposeService> = JSON.parse(stdout).services;
    return Object.entries(services).map(([service, s]) => ({
      service,
      container: s.container_name ?? service,
      profiles: s.profiles ?? [],
      environment: maskEnvironment(s.environment ?? {}),
      envFiles: envFiles[service] ?? [],
      mounts: (s.volumes ?? []).map((v) => ({
        source: unescapeDollar(v.source ?? v.type),
        target: unescapeDollar(v.target),
        readOnly: v.read_only === true,
      })),
    }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The fields of `docker compose config --format json` read above. */
interface ComposeService {
  container_name?: string;
  profiles?: string[];
  environment?: Record<string, string | null>;
  volumes?: { type: string; source?: string; target: string; read_only?: boolean }[];
}

/** Each service of *composeFile* and its own `env_file:` paths, as written there. */
function envFilePaths(composeFile: string): Record<string, string[]> {
  // prettyErrors would quote the bad line, which can hold a value; compose's own tags would warn.
  const file = parseYaml(fs.readFileSync(composeFile, "utf8"), {
    merge: true,
    prettyErrors: false,
    logLevel: "error",
  });
  if (file?.include)
    throw new SandboxError(
      `${composeFile} uses \`include:\`, whose env_file contents can't be kept out of the output`,
      "INFRA_RENDER",
    );
  return Object.fromEntries(
    Object.entries<{ env_file?: unknown } | null>(file?.services ?? {}).map(([name, s]) => [
      name,
      [s?.env_file ?? []]
        .flat()
        .map((f) => (typeof f === "string" ? f : (f as { path: string }).path)),
    ]),
  );
}

/** `config` prints a literal `$` as `$$`. */
const unescapeDollar = (value: string): string => value.replaceAll("$$", () => "$");

/** For a secret written into the compose file itself: the environment compose got holds none. */
function maskEnvironment(environment: Record<string, string | null>) {
  return Object.fromEntries(
    Object.entries(redact(environment) as typeof environment).map(([k, v]) => {
      const value = v && unescapeDollar(v);
      return [k, value && scrub(value) !== value ? MASK : value];
    }),
  );
}

/** An infra container left over from another checkout (SW-610). */
export interface StaleInfraContainer {
  name: string;
  service: string;
  reason: string;
}

/**
 * Why *c* no longer matches the shipped compose file at *composeFile*, or null.
 * Compose stamps the files it ran with; after a checkout moves, a container made
 * from the old path keeps its relative bind mounts (the Caddy picker UI) pointed
 * there, and `feature up` / `proxy-reload` never recreate it. The label, not the
 * bind sources: a missing source comes back as an empty dir on restart, and from
 * a container the host's paths don't exist at all.
 */
export function staleInfraReason(
  c: Pick<Dockerode.ContainerInfo, "Labels">,
  composeFile: string,
): string | null {
  const from = c.Labels?.["com.docker.compose.project.config_files"]?.split(",")[0];
  return from && path.resolve(from) !== path.resolve(composeFile) ? `created from ${from}` : null;
}

/**
 * The shared-infra containers {@link staleInfraReason} flags. Never throws: empty when
 * docker is unreachable or there is no machine config to say where the compose file is.
 */
export async function staleInfraContainers(): Promise<StaleInfraContainer[]> {
  // A workspace container's checkout is /app, so every host-made label differs, and a
  // recreate from there would mount /app paths the host lacks (SW-554). Fixtures never start infra.
  if (insideContainer() && !isFixture()) return [];
  let list: Dockerode.ContainerInfo[];
  let composeFile: string;
  try {
    list = await docker().listContainers({
      all: true,
      filters: { label: [`com.docker.compose.project=${INFRA_PROJECT}`] },
    });
    composeFile = composeInvocation().argv[3];
  } catch {
    return [];
  }
  return list.flatMap((c) => {
    const reason = staleInfraReason(c, composeFile);
    const name = c.Names?.[0]?.replace(/^\//, "") ?? c.Id.slice(0, 12);
    return reason
      ? [{ name, service: c.Labels?.["com.docker.compose.service"] ?? "", reason }]
      : [];
  });
}

/** One warning per stale infra container, naming the command that recreates it. */
export async function warnStaleInfra(): Promise<void> {
  for (const s of await staleInfraContainers()) {
    warn(
      `${s.name} was ${s.reason}, not this checkout: run \`werkmeister infra up\` to recreate it`,
    );
  }
}

/**
 * Split *stale* into the services `up` can recreate (those in *started*, this run's list)
 * and leftovers whose service this checkout's file no longer has: naming one to
 * `compose up` fails every run, or turns on a profile that is off.
 */
export function recreatePlan(
  stale: StaleInfraContainer[],
  started: string[],
): { recreate: string[]; leftover: StaleInfraContainer[] } {
  const known = stale.filter((s) => started.includes(s.service));
  return {
    recreate: [...new Set(known.map((s) => s.service))],
    leftover: stale.filter((s) => !started.includes(s.service)),
  };
}
