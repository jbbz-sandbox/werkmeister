/**
 * Telepresence OSS wrapper for `werkmeister infra intercept` (live testing in k8s dev).
 *
 * Design: this module is the single seam between the werkmeister CLI and the
 * interception tool — arg builders
 * are pure functions, subprocess execution goes through an injectable runner,
 * and every cluster coordinate comes from services.yaml. Swapping the backend
 * (e.g. to mirrord) means replacing this module only.
 */

import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";

import { workspaceForFeature } from "./compose.js";
import { getK8sContext, hostSessionSkipReason, loadServices } from "./config.js";
import { readEnvFile } from "./env_file.js";
import { SandboxError } from "./errors.js";
import { loadFeatureRouters } from "./feature_routing.js";
import { load as loadGlobalConfig } from "./global_config.js";
import { ProcError, run, runAsync } from "./proc.js";
import { info, warn } from "./reporter.js";
import { getServicePort, getSlot } from "./slots.js";

export const MIN_VERSION: [number, number, number] = [2, 30, 0];

/**
 * Homebrew formula for the OSS client, used by `werkmeister machine setup`.
 *
 * Note the tap: `telepresenceio/telepresence` (upstream's own) ships the
 * `-oss` formula at a current version. The `datawire/blackbird` tap does NOT —
 * it stops at 2.19.x, below MIN_VERSION and too old for ambient mode — which is
 * why an earlier iteration of this module concluded brew was unusable and
 * hardcoded the direct download below. Setup still verifies the installed
 * version after brew runs and falls back to {@link downloadHint} if the formula
 * somehow yields something older.
 */
export const BREW_FORMULA = "telepresenceio/telepresence/telepresence-oss";

/** The release asset for this platform and arch, or null when upstream ships none. */
export function releaseAsset(platform: NodeJS.Platform, arch: string): string | null {
  const cpu = arch === "x64" ? "amd64" : arch === "arm64" ? "arm64" : null;
  if (!cpu || (platform !== "darwin" && platform !== "linux")) return null;
  return `telepresence-${platform}-${cpu}`;
}

export function downloadUrl(asset: string): string {
  return `https://github.com/telepresenceio/telepresence/releases/latest/download/${asset}`;
}

/** Where a direct download goes: brew's bin on macOS, ~/.local/bin (no sudo) elsewhere. */
export function installTarget(
  platform: NodeJS.Platform,
  home: string,
  arch: string = process.arch,
): string {
  if (platform === "darwin")
    return arch === "arm64" ? "/opt/homebrew/bin/telepresence" : "/usr/local/bin/telepresence";
  return path.join(home, ".local", "bin", "telepresence");
}

/** The manual download command for this machine. */
export function downloadHint(platform: NodeJS.Platform, arch: string, home: string): string {
  const asset = releaseAsset(platform, arch);
  if (!asset) return `no Telepresence release for ${platform}/${arch}`;
  const target = installTarget(platform, home, arch);
  // Download beside the target and move it in: a running client can't be overwritten in place.
  const tmp = `${target}.download`;
  return `curl -fL ${downloadUrl(asset)} -o ${tmp} && chmod +x ${tmp} && mv ${tmp} ${target}`;
}

export function installMethod(platform: NodeJS.Platform): "brew" | "download" {
  return platform === "darwin" ? "brew" : "download";
}

export function installHint(platform: NodeJS.Platform, arch: string, home: string): string {
  const need = `Install Telepresence OSS >= ${MIN_VERSION.join(".")}`;
  const download = downloadHint(platform, arch, home);
  return installMethod(platform) === "brew"
    ? `${need} with \`brew install ${BREW_FORMULA}\`, or by direct release download: ${download}`
    : `${need} by direct release download: ${download}`;
}

export type Runner = (cmd: string[]) => [number, string];

/** shutil.which equivalent: first executable *cmd* on PATH, or null. */
function which(cmd: string): string | null {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, cmd);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  return null;
}

/**
 * *cmd* as a default runner may spawn it. Under a test runner a bare `telepresence` is refused:
 * a test that moves HOME turns {@link hostSessionSkipReason} off, and the real binary's
 * `quit -s` would end the user's daemon and every workspace's intercepts (SW-1153). A test
 * opts in by naming its stub in WERKMEISTER_TELEPRESENCE_BIN, so only that file can run.
 */
function testSafeCmd(cmd: string[]): string[] | [number, string] {
  if (cmd[0] !== "telepresence" || !(process.env.NODE_TEST_CONTEXT || process.env.VITEST))
    return cmd;
  const bin = process.env.WERKMEISTER_TELEPRESENCE_BIN;
  if (bin && path.isAbsolute(bin)) return [bin, ...cmd.slice(1)];
  process.stderr.write(
    "telepresence refused in a test without WERKMEISTER_TELEPRESENCE_BIN (SW-1153)\n",
  );
  return [127, "telepresence: refused under a test runner (SW-1153)"];
}

/** The runners' shared mapping: a missing binary is 127, a timeout 124; undefined means rethrow. */
function procErrorResult(e: unknown, cmd: string[], timeout: number): [number, string] | undefined {
  if (!(e instanceof ProcError)) return undefined;
  if (e.code === "ENOENT") return [127, `${cmd[0]}: command not found`];
  if (e.code === "ETIMEDOUT") return [124, `${cmd.join(" ")}: timed out after ${timeout}s`];
  return undefined;
}

/** Run *cmd*, returning [returncode, combined output]. Throws only what `procErrorResult` does not map. */
export function _run(cmd: string[], timeout = 120): [number, string] {
  const safe = testSafeCmd(cmd);
  if (typeof safe[0] === "number") return safe as [number, string];
  const argv = safe as string[];
  let res;
  try {
    res = run(argv, { capture: true, timeout });
  } catch (e) {
    const mapped = procErrorResult(e, cmd, timeout);
    if (mapped) return mapped;
    throw e;
  }
  return [res.status, ((res.stdout || "") + (res.stderr || "")).trim()];
}

/**
 * The async sibling of {@link Runner}. `_run` is `spawnSync`, which blocks the
 * whole event loop of whatever imported this library -- fine for a CLI that is
 * about to exit, fatal for a server serving other requests meanwhile.
 */
export type AsyncRunner = (cmd: string[]) => Promise<[number, string]>;

/**
 * {@link _run}'s contract -- [returncode, combined output], no throw for a
 * missing binary or a timeout -- on top of {@link runAsync}.
 *
 * An abort is NOT flattened into a returncode: the caller asked for the work to
 * stop, so the ProcError propagates rather than being reported as a
 * telepresence failure.
 */
export async function runAsyncRunner(
  cmd: string[],
  signal?: AbortSignal,
  timeout = 120,
): Promise<[number, string]> {
  const safe = testSafeCmd(cmd);
  if (typeof safe[0] === "number") return safe as [number, string];
  const argv = safe as string[];
  let res;
  try {
    res = await runAsync(argv, { capture: true, timeout, signal });
  } catch (e) {
    // An abort (ABORT_ERR) maps to undefined, so it propagates.
    const mapped = procErrorResult(e, cmd, timeout);
    if (mapped) return mapped;
    throw e;
  }
  return [res.status, ((res.stdout || "") + (res.stderr || "")).trim()];
}

/**
 * Whether something accepts connections on localhost:*port* within *timeoutMs*.
 *
 * Resolves false rather than rejecting or hanging: every caller only wants the
 * boolean, and a closed port is the expected answer, not an error.
 */
export function portOpen(port: number, timeoutMs = 1000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let done = false;
    const finish = (ok: boolean): void => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
    socket.connect(port, "localhost");
  });
}

/** Extract the first vX.Y.Z in *output* as an int tuple, or null. */
export function parseVersion(output: string): [number, number, number] | null {
  const match = /v(\d+)\.(\d+)\.(\d+)/.exec(output);
  if (!match) {
    return null;
  }
  return [
    Number.parseInt(match[1], 10),
    Number.parseInt(match[2], 10),
    Number.parseInt(match[3], 10),
  ];
}

/** Component-wise less-than for a (major, minor, patch) triple. */
export function versionLt(a: [number, number, number], b: [number, number, number]): boolean {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i];
  }
  return false;
}

/** Return a human-readable problem with the telepresence client, or null if OK. */
export async function versionError(
  runner: AsyncRunner = (cmd) => runAsyncRunner(cmd),
): Promise<string | null> {
  if (which("telepresence") === null) {
    return `telepresence not found on PATH. ${installHint(process.platform, process.arch, os.homedir())}`;
  }
  const [rc, out] = await runner(["telepresence", "version"]);
  const version = parseVersion(out);
  if (rc !== 0 || version === null) {
    const first = out ? out.split("\n")[0] : "no output";
    return `could not determine telepresence version (${first}). ${installHint(process.platform, process.arch, os.homedir())}`;
  }
  if (versionLt(version, MIN_VERSION)) {
    const have = version.join(".");
    const need = MIN_VERSION.join(".");
    return `telepresence ${have} is too old (need >= ${need}). ${installHint(process.platform, process.arch, os.homedir())}`;
  }
  return null;
}

/**
 * No `--server` override for docker mode: 2.31 rewrites a loopback API server
 * address for the containerized daemon on its own (verified against OrbStack's
 * `https://127.0.0.1:26443`, which the daemon reports back as
 * `https://host.docker.internal:26443`). The intercept side is NOT symmetrical —
 * see {@link DAEMON_HOST_ADDRESS}.
 */
export function buildConnectArgs(context: string, namespace: string, docker = false): string[] {
  const args = ["telepresence", "connect"];
  if (docker) {
    args.push("--docker");
  }
  args.push("--context", context, "--namespace", namespace);
  return args;
}

/**
 * Where a containerized daemon reaches the intercept target.
 *
 * `--address` defaults to 127.0.0.1, which for `connect --docker` is the DAEMON
 * CONTAINER's loopback — nothing listens there, and the cluster sees the
 * intercept answer `{"error":"EOF"}` while the local container sits untouched on
 * the host. Verified live against OrbStack's k8s: with this address the
 * header-scoped request reaches the local port and unheadered traffic still
 * reaches the cluster workload.
 */
export const DAEMON_HOST_ADDRESS = "host.docker.internal";

/**
 * The name `connect --docker` gives its daemon (2.31, observed). Docker-mode
 * commands pass it as `--use`: any unqualified telepresence call (an older
 * `list -i` poller's implicit connect) starts a host user daemon beside it, and
 * with two daemons an unqualified command refuses to pick one (SW-12).
 */
export function dockerDaemonName(context: string, namespace: string): string {
  return `${context}-${namespace}-cn`;
}

export function buildInterceptArgs(
  deployment: string,
  localPort: number,
  portId: number,
  feature: string,
  docker = false,
): string[] {
  // --port <local>:<identifier>. *portId* is the Service port NUMBER (k8s_port),
  // NOT the port name: a Service commonly names its `targetPort` (the
  // ambient-mesh precondition, telepresenceio#3990) while leaving the Service
  // `port` itself unnamed, so `:http` returns "no interceptable port matching
  // port http" while the number resolves. Verified live in the Phase-0 spike.
  // --mount false: singular in 2.30.1; disables the FUSE volume mount (we only route traffic).
  return [
    "telepresence",
    "intercept",
    deployment,
    "--port",
    `${localPort}:${portId}`,
    "--http-header",
    `x-feature=${feature}`,
    "--mount",
    "false",
    // Host mode leaves this alone: 127.0.0.1 is already the right laptop.
    ...(docker ? ["--address", DAEMON_HOST_ADDRESS] : []),
  ];
}

export function buildLeaveArgs(deployment: string): string[] {
  // `telepresence leave` is deprecated in 2.30.1 → `detach` (same positional shape:
  // `detach <attachment_name>`). Name kept as buildLeaveArgs to match the `--leave`
  // user-facing verb and its callers.
  return ["telepresence", "detach", deployment];
}

export function buildUninstallArgs(deployments: string[]): string[] {
  return ["telepresence", "uninstall", ...deployments];
}

/** `-s` stops every local daemon, containerized ones included (telepresence >= 2.18). */
export function buildQuitArgs(): string[] {
  return ["telepresence", "quit", "-s"];
}

/** The header the CLI scopes every intercept by (see buildInterceptArgs). */
export const FEATURE_HEADER = "x-feature";

export function buildListInterceptsArgs(): string[] {
  // `-i` narrows the workload list to *intercepted* workloads only, so presence
  // in the result IS the answer — no discriminator field to sniff on the
  // unfiltered list. (`--output json` is deprecated in 2.30.1 → `--format`.)
  return ["telepresence", "list", "-i", "--format", "json"];
}

/**
 * Why *service* can't be intercepted, or null if it can.
 *
 * The single definition of "interceptable", shared by `werkmeister infra intercept` (which
 * turns a non-null into a fatal error) and `werkmeister feature status --intercepts` (which
 * reports it). Returns the predicate half of a sentence — callers prefix the
 * service name, e.g. `'frontend' ${blocker}`.
 */
export function interceptBlocker(svcDef: unknown): string | null {
  if (typeof svcDef !== "object" || svcDef === null || Array.isArray(svcDef)) {
    return "is not defined in ~/.werkmeister/services.yaml.";
  }
  const svc = svcDef as Record<string, unknown>;
  const missing = missingClusterKeys(svc);
  if (missing.length) {
    return `has no ${missing.join("/")} in services.yaml — not interceptable.`;
  }
  if (!svc["k8s_port_name"]) {
    return (
      "has no k8s_port_name in services.yaml. Interception under Istio ambient " +
      "requires a NAMED Service targetPort; add the port name there once the " +
      "service's manifests are fixed."
    );
  }
  return null;
}

// k8s_port is the intercept --port identifier (the Service port NUMBER); see
// buildInterceptArgs re: why the number, not k8s_port_name.
const CLUSTER_KEYS = ["k8s_deployment", "k8s_namespace", "k8s_port"];

function missingClusterKeys(svc: Record<string, unknown>): string[] {
  return CLUSTER_KEYS.filter((k) => !svc[k]);
}

/**
 * Whether *svcDef* is a cluster service — one telepresence could ever intercept.
 *
 * False for CLIs, libraries and anything else with no Deployment, which a UI
 * shows no intercept control for (SW-21). True for a cluster service still
 * blocked on k8s_port_name: that one keeps a disabled control with its reason.
 */
export function isRemoteService(svcDef: unknown): boolean {
  return (
    typeof svcDef === "object" &&
    svcDef !== null &&
    !Array.isArray(svcDef) &&
    missingClusterKeys(svcDef as Record<string, unknown>).length === 0
  );
}

/**
 * Active intercepts from *stdout* of {@link buildListInterceptsArgs}, as
 * deployment name → the feature owning it (the `x-feature` header filter), or
 * null when that filter can't be read.
 *
 * A deployment is present iff it is intercepted. Any parse miss yields an empty
 * map — intercept state is decoration on a status view, never worth an error.
 */
export function parseInterceptList(stdout: string): Map<string, string | null> {
  const found = new Map<string, string | null>();
  const text = String(stdout || "").trim();
  if (!text) {
    return found;
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return found;
  }
  if (!Array.isArray(data)) {
    return found;
  }
  for (const entry of data) {
    if (typeof entry !== "object" || entry === null) continue;
    const workload = entry as Record<string, any>;
    const name = workload["name"];
    const infos = workload["intercept_info"];
    if (typeof name !== "string" || !name || !Array.isArray(infos) || !infos.length) {
      continue;
    }
    found.set(name, featureOf(infos[0]));
  }
  return found;
}

/** The `x-feature` header filter value of one intercept_info entry, or null. */
function featureOf(info: unknown): string | null {
  if (typeof info !== "object" || info === null) return null;
  const filters = (info as Record<string, any>)["spec"]?.["header_filters"];
  if (typeof filters !== "object" || filters === null) return null;
  // Telepresence echoes the header name as given; `--http-header x-feature=…`
  // comes back lowercase in 2.30.1, but match case-insensitively regardless.
  for (const [key, value] of Object.entries(filters as Record<string, unknown>)) {
    if (key.toLowerCase() === FEATURE_HEADER && typeof value === "string") {
      return value;
    }
  }
  return null;
}

export interface InterceptState {
  /** False only when the binary is missing; a too-old or broken client still counts. */
  installed: boolean;
  /** False when telepresence couldn't be asked (absent, disconnected, or errored). */
  available: boolean;
  /** The namespace the daemon is connected to, or null. */
  namespace: string | null;
  /** Deployment name → owning feature (null if unreadable). */
  intercepts: Map<string, string | null>;
}

/**
 * `overrides.telepresence` from the global config: `false` keeps werkmeister from starting
 * telepresence on its own (SW-920); unset or `true` is on. An explicit leave still runs.
 */
function telepresenceEnabled(): boolean {
  return (
    (loadGlobalConfig()["overrides"] as Record<string, unknown> | undefined)?.["telepresence"] !==
    false
  );
}

/**
 * Read active intercepts. Never throws.
 *
 * No `which()` pre-check: a missing binary is ENOENT, which {@link _run} already
 * turns into rc 127 at effectively zero cost. Status runs before `list` because
 * `list` on a disconnected daemon implicitly connects — a daemon launch on every
 * status poll (SW-12). Upstream documents `user_daemon` as the host-mode status
 * key, which `parseConnectedNamespace` reads.
 */
export async function listIntercepts(
  runner: AsyncRunner = (cmd) => runAsyncRunner(cmd),
): Promise<InterceptState> {
  const none = new Map<string, string | null>();
  if (hostSessionSkipReason() || !telepresenceEnabled()) {
    return { installed: false, available: false, namespace: null, intercepts: none };
  }
  const [rc, out] = await runner(STATUS_ARGS);
  if (rc === 127) {
    return { installed: false, available: false, namespace: null, intercepts: none };
  }
  let namespace = parseConnectedNamespace(rc, out);
  let use: string[] = [];
  // Several daemons (see dockerDaemonName): read the one that is connected.
  for (const name of namespace === null ? daemonChoices(out) : []) {
    namespace = parseConnectedNamespace(...(await runner([...STATUS_ARGS, "--use", name])));
    if (namespace !== null) {
      use = ["--use", name];
      break;
    }
  }
  if (namespace === null) {
    return { installed: true, available: false, namespace, intercepts: none };
  }
  const [lrc, lout] = await runner([...buildListInterceptsArgs(), ...use]);
  if (lrc !== 0) {
    return { installed: true, available: false, namespace, intercepts: none };
  }
  return { installed: true, available: true, namespace, intercepts: parseInterceptList(lout) };
}

/**
 * The namespace the user daemon is connected to, or null if disconnected.
 *
 * Any parse miss is treated as disconnected — the caller then (re)connects,
 * which is idempotent-safe. Shape verified against the Phase-0 spike's saved
 * `telepresence status --format json`: the
 * connected daemon is the top-level `daemon` object in 2.30.1 (docker mode). We
 * also check `user_daemon` as a fallback — the host-mode shape couldn't be
 * captured live (root-daemon install needs interactive sudo), and a wrong guess
 * only costs a redundant reconnect, never correctness.
 */
export function connectedNamespace(runner: Runner = _run): string | null {
  return parseConnectedNamespace(...runner(STATUS_ARGS));
}

const STATUS_ARGS = ["telepresence", "status", "--format", "json"];

/** The daemon names in telepresence's "multiple daemons are running, please select a or b" refusal. */
function daemonChoices(out: string): string[] {
  const m = /please select (.+?) using the --use/.exec(out);
  return m ? m[1].split(/, | or /) : [];
}

/** The parse half of {@link connectedNamespace}, shared with the async path. */
function parseConnectedNamespace(rc: number, out: string): string | null {
  if (rc !== 0) {
    return null;
  }
  let data: Record<string, any>;
  try {
    data = JSON.parse(out);
  } catch {
    return null;
  }
  const daemon = data["daemon"] || data["user_daemon"] || {};
  if (daemon["status"] === "Connected" || daemon["running"]) {
    return daemon["namespace"] || null;
  }
  return null;
}

/**
 * The daemon runs once per user, not per HOME: a with-temp-home or fixture run must not
 * intercept or leave through it, or it ends or rebinds other workspaces' intercepts (SW-1074).
 */
function refuseHostSession(): void {
  const skip = hostSessionSkipReason();
  if (skip) throw new SandboxError(`Intercepts are off under ${skip}.`, "HOST_SESSION");
}

/**
 * Connect the telepresence daemon to *namespace*, reusing a live session.
 *
 * A session bound to a different namespace is quit first — telepresence
 * binds one namespace per connect, and a stale binding intercepts nothing.
 */
export async function ensureConnected(
  context: string,
  namespace: string,
  docker = false,
  runner: AsyncRunner = (cmd) => runAsyncRunner(cmd),
): Promise<void> {
  if (hostSessionSkipReason()) return;
  const use = docker ? ["--use", dockerDaemonName(context, namespace)] : [];
  const current = parseConnectedNamespace(...(await runner([...STATUS_ARGS, ...use])));
  if (current === namespace) {
    return;
  }
  // Quit unconditionally before reconnecting: we only get here when the
  // daemon is bound elsewhere OR status couldn't be read (rc!=0 → null). In
  // both cases a stale/uncertain session must be cleared first; `quit -s` is
  // idempotent and harmless when nothing is connected.
  await runner(["telepresence", "quit", "-s"]);
  const [rc, out] = await runner(buildConnectArgs(context, namespace, docker));
  if (rc !== 0) {
    throw new Error(`telepresence connect failed: ${out || "no output"}`);
  }
}

/** SERVICES list from a workspace .env (same format `werkmeister feature up` reads). */
function servicesFromEnv(envPath: string): string[] {
  let services = "";
  try {
    services = readEnvFile(envPath)["SERVICES"] ?? "";
  } catch {
    return [];
  }
  return services
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Best-effort: leave the intercepts of *feature*'s local services.
 *
 * Called from `werkmeister feature down` — must never block teardown, so a missing
 * binary, missing workspace, or failed leave is silently skipped. Returns
 * the deployments actually left.
 */
export function leaveFeatureIntercepts(feature: string, runner: Runner = _run): string[] {
  if (hostSessionSkipReason() || !telepresenceEnabled() || which("telepresence") === null) {
    return [];
  }
  const workspace = workspaceForFeature(feature);
  if (workspace === null) {
    return [];
  }
  const services = servicesFromEnv(path.join(workspace, ".env"));
  if (!services.length) {
    return [];
  }
  const registry = loadServices();
  const left: string[] = [];
  for (const svc of services) {
    const deployment = deploymentOf(registry[svc]);
    if (!deployment) {
      continue;
    }
    const [rc] = runner(buildLeaveArgs(deployment));
    if (rc === 0) {
      left.push(deployment);
    }
  }
  return left;
}

/**
 * After *left* were detached, uninstall the traffic agent of each one no other
 * intercept still uses, and quit every local daemon when no intercept remains
 * (SW-42; SW-2 left an agent at ~27% CPU and duplicate daemons). An unreadable
 * intercept list does neither: guessing could end another feature's intercept.
 * Never throws for a telepresence failure; the leave itself already succeeded.
 */
export async function releaseIdleTelepresence(
  left: string[],
  runner: AsyncRunner = (cmd) => runAsyncRunner(cmd),
): Promise<{ uninstalled: string[]; quit: boolean }> {
  const result = { uninstalled: [] as string[], quit: false };
  if (!left.length) {
    return result;
  }
  // ponytail: `list -i` sees the connected namespace only, so an intercept in
  // another namespace doesn't hold off the quit. The registry uses one today.
  const [rc, out] = await runner(buildListInterceptsArgs());
  // parseInterceptList maps unparseable output to "no intercepts", which here
  // would quit someone else's daemons, so anything but a JSON array is unreadable.
  let listed: unknown = [];
  try {
    listed = out.trim() ? JSON.parse(out) : [];
  } catch {
    listed = null;
  }
  if (rc !== 0 || !Array.isArray(listed)) {
    warn("Could not read telepresence intercepts -- leaving traffic agents and daemons in place");
    return result;
  }
  const remaining = parseInterceptList(out);

  const idle = left.filter((d) => !remaining.has(d));
  if (idle.length) {
    const [urc, uout] = await runner(buildUninstallArgs(idle));
    if (urc === 0) {
      result.uninstalled = idle;
      info(`Uninstalled traffic agent(s): ${idle.join(", ")}`);
    } else {
      warn(`Could not uninstall traffic agent(s) ${idle.join(", ")}: ${uout || "no output"}`);
    }
  }

  if (remaining.size === 0) {
    const [qrc, qout] = await runner(buildQuitArgs());
    if (qrc === 0) {
      result.quit = true;
      info("Stopped telepresence daemons");
    } else {
      warn(`Could not stop telepresence daemons: ${qout || "no output"}`);
    }
  }
  return result;
}

/** The k8s deployment behind a services.yaml entry, or undefined. */
function deploymentOf(svcDef: unknown): string | undefined {
  return typeof svcDef === "object" && svcDef !== null && !Array.isArray(svcDef)
    ? (svcDef as Record<string, any>)["k8s_deployment"]
    : undefined;
}

/**
 * Validate *service* is one of *localServices* with full k8s coordinates, and
 * return its services.yaml definition.
 *
 * *localServices* is the caller's `SERVICES` list. It is passed in rather than
 * read from a workspace `.env` here because a `.env` is a cwd-shaped CLI
 * concern; a server calling this has already resolved which services it runs.
 */
function resolveServiceDef(service: string, localServices: string[]): Record<string, any> {
  if (!localServices.includes(service)) {
    throw new SandboxError(
      `'${service}' is not a local service of this workspace ` +
        `(SERVICES=${localServices.join(",") || "(none)"}). Add it to ` +
        "workspace.yml services and rerun `werkmeister workspace init`.",
      "NOT_LOCAL",
    );
  }
  // Interceptability is defined once, in interceptBlocker, so `werkmeister feature status
  // --intercepts` reports exactly what this function enforces.
  const svcDef = loadServices()[service];
  const blocker = interceptBlocker(svcDef);
  if (blocker) {
    throw new SandboxError(`'${service}' ${blocker}`, "NOT_INTERCEPTABLE");
  }
  return svcDef;
}

/**
 * What {@link startIntercept} intercepts, and for which feature.
 *
 * @example
 * ```ts
 * import {
 *   readServicesFromWorkspace,
 *   resolveWorkspaceDir,
 *   type InterceptArgs,
 * } from "werkmeister-core/sdk";
 *
 * const localServices = readServicesFromWorkspace(await resolveWorkspaceDir("my-workspace"));
 * const args: InterceptArgs = {
 *   feature: "my-feature",
 *   service: "api",
 *   localServices,
 *   signal: AbortSignal.timeout(60_000),
 * };
 * console.log(`intercepting ${args.service} for ${args.feature}`);
 * ```
 */
export interface InterceptArgs {
  /** The feature whose local container receives the traffic; its containers must be up. */
  feature: string;
  /** The registry service to intercept; must be one of `localServices` and have k8s coordinates in the registry. */
  service: string;
  /** The workspace's services, e.g. from {@link readServicesFromWorkspace}. */
  localServices: string[];
  /** Connect through telepresence's containerized daemon (`telepresence connect --docker`) instead of the host one. */
  dockerDaemon?: boolean;
  /** Aborts the telepresence subprocesses. */
  signal?: AbortSignal;
}

/**
 * The intercept {@link startIntercept} set up.
 *
 * @example
 * ```ts
 * import { startIntercept, type InterceptResult } from "werkmeister-core/sdk";
 *
 * const r: InterceptResult = await startIntercept({
 *   feature: "my-feature",
 *   service: "api",
 *   localServices: ["api"],
 * });
 * console.log(`${r.namespace}/${r.deployment} → localhost:${r.localPort}`);
 * if (r.remoteHost)
 *   console.log(`send requests to ${r.remoteHost} with header ${r.header}: my-feature`);
 * ```
 */
export interface InterceptResult {
  /** The intercepted service. */
  service: string;
  /** The kube context the intercept runs in. */
  context: string;
  /** The k8s namespace of the deployment. */
  namespace: string;
  /** The k8s Deployment whose traffic is rerouted. */
  deployment: string;
  /** The localhost port the matching requests now reach. */
  localPort: number;
  /** The request header the intercept filters on; only requests whose value is the feature name are rerouted. */
  header: string;
  /** The service's cluster hostname, or null if it routes no ingress. */
  remoteHost: string | null;
}

// Every subprocess goes through `runAsyncRunner`, so neither a bad request nor a
// slow `telepresence connect` can take down a host serving other work.
// Argument validation runs before the version probe: a caller that asked for a
// service it does not run should hear that, not "install telepresence", and the
// cheap check never spawns anything.
/**
 * Starts a telepresence intercept that sends a service's cluster traffic to
 * this workspace's local container. Only requests carrying the workspace's
 * feature header are rerouted, so other users of the cluster are not affected.
 * Runs in-process; it shells out to `telepresence` (connecting first if needed).
 *
 * @param a - The intercept to start:
 *   - `feature`: the workspace's feature name; its containers must be up.
 *   - `service`: the service to intercept, with k8s coordinates in
 *     `~/.werkmeister/services.yaml`.
 *   - `localServices`: the workspace's services (see
 *     `readServicesFromWorkspace`); `service` must be one of them.
 *   - `dockerDaemon`: connect through a containerized telepresence daemon.
 *   - `signal`: aborts the telepresence calls.
 * @returns Where the intercept runs: `context`, `namespace`, `deployment`, the
 *   `localPort` it targets, the `header` it filters on, and `remoteHost` (the
 *   service's cluster hostname, or null when it has no ingress).
 * @throws {@link SandboxError} with a `code` saying why: `NOT_LOCAL` (not one
 *   of `localServices`), `NOT_INTERCEPTABLE` (no k8s coordinates),
 *   `TELEPRESENCE_VERSION` (missing or unsupported telepresence), `NOT_RUNNING`
 *   (the workspace has no slot), `PORT_CLOSED` (the local container isn't
 *   listening), `INTERCEPT_FAILED`, or `FIXTURE` (intercepts are off under
 *   `WERKMEISTER_FIXTURE`).
 *
 * @example
 * ```ts
 * import {
 *   readServicesFromWorkspace,
 *   resolveWorkspaceDir,
 *   startIntercept,
 * } from "werkmeister-core/sdk";
 *
 * const dir = await resolveWorkspaceDir("my-workspace");
 * const localServices = readServicesFromWorkspace(dir);
 * const result = await startIntercept({ feature: "my-feature", service: "api", localServices });
 * console.log(`${result.deployment} → localhost:${result.localPort} (${result.header})`);
 * ```
 */
export async function startIntercept(a: InterceptArgs): Promise<InterceptResult> {
  refuseHostSession();
  if (!telepresenceEnabled()) {
    throw new SandboxError(
      "Intercepts are off: remove `telepresence: false` under `overrides:` in ~/.werkmeister/config.yaml to use them.",
      "TELEPRESENCE_DISABLED",
    );
  }
  const svcDef = resolveServiceDef(a.service, a.localServices);
  const runner: AsyncRunner = (cmd) => runAsyncRunner(cmd, a.signal);

  const problem = await versionError(runner);
  if (problem) {
    throw new SandboxError(problem, "TELEPRESENCE_VERSION");
  }

  const slot = await getSlot(a.feature);
  if (slot === null) {
    throw new SandboxError(
      `Feature '${a.feature}' has no allocated slot — run \`werkmeister feature up ${a.feature}\` first.`,
      "NOT_RUNNING",
    );
  }
  const localPort = getServicePort(slot, svcDef["port_offset"] ?? 0);
  if (!(await portOpen(localPort))) {
    throw new SandboxError(
      `${a.service} is not listening on localhost:${localPort} — ` +
        `run \`werkmeister feature up ${a.feature}\` first (the local container is the intercept target).`,
      "PORT_CLOSED",
    );
  }

  const context = getK8sContext();
  const namespace = svcDef["k8s_namespace"];
  const deployment = svcDef["k8s_deployment"];

  info(`Connecting to ${namespace} on ${context}...`);
  await ensureConnected(context, namespace, Boolean(a.dockerDaemon), runner);

  info(`Intercepting ${deployment} → localhost:${localPort} (x-feature=${a.feature})...`);
  const [rc, out] = await runner([
    ...buildInterceptArgs(
      deployment,
      localPort,
      svcDef["k8s_port"],
      a.feature,
      Boolean(a.dockerDaemon),
    ),
    ...(a.dockerDaemon ? ["--use", dockerDaemonName(context, namespace)] : []),
  ]);
  if (rc !== 0) {
    throw new SandboxError(
      `telepresence intercept failed: ${out || "no output"}`,
      "INTERCEPT_FAILED",
    );
  }

  return {
    service: a.service,
    context,
    namespace,
    deployment,
    localPort,
    header: FEATURE_HEADER,
    // The service's remote (cluster) hostname is where Caddy sends cluster-bound
    // traffic; a request there carrying the header (or the X-Feature cookie,
    // which Caddy copies into the header) is what the intercept reroutes to
    // your laptop.
    remoteHost: loadFeatureRouters()[a.service]?.remoteHostname ?? null,
  };
}

/**
 * Which intercepts {@link leaveIntercept} ends.
 *
 * @example
 * ```ts
 * import { leaveIntercept, type LeaveInterceptArgs } from "werkmeister-core/sdk";
 *
 * const args: LeaveInterceptArgs = {
 *   feature: "my-feature",
 *   service: "api",
 *   localServices: ["api", "web"],
 * };
 * const left = await leaveIntercept(args);
 * console.log(left.length ? `left ${left.join(", ")}` : "no intercept to leave");
 * ```
 */
export interface LeaveInterceptArgs {
  /** The feature whose intercepts end. */
  feature: string;
  /** One service to leave; null or absent leaves every local service of the feature. */
  service?: string | null;
  /** The workspace's services; without `service`, every one with a k8s deployment is left. */
  localServices: string[];
  /** Leave through the containerized daemon, as when the intercept was started with `dockerDaemon: true`. */
  dockerDaemon?: boolean;
  /** Aborts the telepresence subprocesses. */
  signal?: AbortSignal;
}

// The best-effort sweep matches `leaveFeatureIntercepts`, which
// `werkmeister feature down` calls where a failure must never block teardown.
/**
 * Ends a workspace's telepresence intercepts. With `service` set it ends that
 * one and throws if it can't; without it, it tries every local service and
 * skips failures. Afterwards it removes traffic agents no other intercept uses,
 * and quits telepresence when no intercept remains. Runs in-process; it shells
 * out to `telepresence`.
 *
 * @param a - What to leave:
 *   - `feature`: the workspace's feature name.
 *   - `service`: one service to leave; null or absent leaves all of them.
 *   - `localServices`: the workspace's services (see
 *     `readServicesFromWorkspace`).
 *   - `dockerDaemon`: leave through the containerized daemon, as when the
 *     intercept was started with `dockerDaemon: true`.
 *   - `signal`: aborts the telepresence calls.
 * @returns The k8s deployments actually left; empty when none were.
 * @throws {@link SandboxError} only when `service` is set: `NOT_LOCAL`,
 *   `NOT_INTERCEPTABLE`, or `INTERCEPT_FAILED` when telepresence refused.
 *
 * @example
 * ```ts
 * import {
 *   leaveIntercept,
 *   readServicesFromWorkspace,
 *   resolveWorkspaceDir,
 * } from "werkmeister-core/sdk";
 *
 * const localServices = readServicesFromWorkspace(await resolveWorkspaceDir("my-workspace"));
 * const left = await leaveIntercept({ feature: "my-feature", localServices });
 * console.log(`Left: ${left.join(", ") || "nothing"}`);
 * ```
 */
export async function leaveIntercept(a: LeaveInterceptArgs): Promise<string[]> {
  refuseHostSession();
  // Every call, the post-leave cleanup included, goes to the daemon the intercept used.
  const runnerIn =
    (namespace: string): AsyncRunner =>
    (cmd) =>
      runAsyncRunner(
        a.dockerDaemon ? [...cmd, "--use", dockerDaemonName(getK8sContext(), namespace)] : cmd,
        a.signal,
      );
  if (a.service) {
    const svcDef = resolveServiceDef(a.service, a.localServices);
    const deployment = svcDef["k8s_deployment"];
    const runner = runnerIn(svcDef["k8s_namespace"]);
    const [rc, out] = await runner(buildLeaveArgs(deployment));
    if (rc !== 0) {
      throw new SandboxError(
        `Could not leave intercept: ${out || "no output"}`,
        "INTERCEPT_FAILED",
      );
    }
    await releaseIdleTelepresence([deployment], runner);
    return [deployment];
  }
  const registry = loadServices();
  const left: string[] = [];
  // Releasing goes through the last service's daemon: the registry uses one
  // namespace today. The initial runner only ever sees an empty `left`, a no-op.
  let runner = runnerIn("default");
  for (const svc of a.localServices) {
    const deployment = deploymentOf(registry[svc]);
    if (!deployment) {
      continue;
    }
    runner = runnerIn(registry[svc]["k8s_namespace"] ?? "default");
    const [rc] = await runner(buildLeaveArgs(deployment));
    if (rc === 0) {
      left.push(deployment);
    }
  }
  await releaseIdleTelepresence(left, runner);
  return left;
}
