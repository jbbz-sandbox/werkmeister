/**
 * The feature lifecycle — `up`/`down`/`stop`/`restart` — as callable functions.
 *
 * These are the sequences `apps/cli/src/commands/*` used to *be*. Splitting them
 * out is what lets a caller that is not a process — the dashboard, an MCP server
 * — drive a feature without a subprocess, which is the whole point of §5 of the
 * migration design.
 *
 * The convention, so the boundary is one rule and not four:
 *
 * - the feature is always an explicit argument; nothing here reads `process.cwd()`
 *   or `process.env.FEATURE`,
 * - a failure is a `SandboxError` with a code, never a `process.exit`,
 * - progress goes through the reporter (`info`/`warn`/`error`), but banners,
 *   tables and next-step hints do not — those are the CLI's rendering, and stay
 *   in the CLI,
 * - the return value is a plain object the caller can branch on.
 *
 * *feature* is a real feature throughout. `infra` is a CLI-level target that
 * routes to `werkmeister-core/infra` before reaching any of this — passing it here
 * finds no slot, which `stop`/`restart` reject as `NOT_RUNNING` and `down`
 * merely warns about. `werkmeister infra up` is the one that does not even reach
 * `infra`: it means `werkmeister infra connect`, which is still a command module, so that
 * branch stays in the CLI until row 5g moves it.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  agentOf,
  claimLastStop,
  clearPaused,
  clearWaiting,
  type LastStop,
  leftOver,
  nudgePath,
  readPaused,
  readSessions,
  readWaiting,
  STALE_SESSION_MS,
  sessionGone,
  writeLastStop,
  writeNudge,
  writePaused,
  writeWaiting,
} from "./agent_state.js";
import { handedOverFrom } from "./build_handover.js";
import { ensureSharedNetwork, isCaddyRunning, reloadCaddy, startCaddy } from "./caddy.js";
import { Colors } from "./colors.js";
import {
  type ContainerStatus,
  // Both spellings: `up`/`down` take an AbortSignal and use the async pair;
  // `remove`/`clean` are not signal verbs (spec D4) and keep the sync ones.
  composeDown,
  composeDownAsync,
  composeRestart,
  composeStop,
  composeUp,
  composeUpAsync,
  composeUpServiceAsync,
  dependencyOrder,
  getContainerStatus,
  isOneShotService,
  legacyProjectName,
  liveProject,
  projectName,
  workspaceForFeature,
} from "./compose.js";
import { COMPOSE_FILE, migrateWorkspaceCompose } from "./compose_file.js";
import { K8S_FORWARDS_CONTAINER } from "./compose_infra.js";
import {
  getVolumeBaseNames,
  loadPorts,
  loadServices,
  needsCluster,
  type ServicesConfig,
  sharedProxySkipReason,
} from "./config.js";
import {
  containerLogs,
  docker,
  listVolumes,
  projectContainers,
  removeVolume,
  runningExecCommands,
} from "./docker.js";
import { dotDir } from "./dot_dir.js";
import { readEnvFile } from "./env_file.js";
import { SandboxError } from "./errors.js";
import {
  type HostLookup,
  ingressHostnames,
  loadFeatureRouters,
  warnUnresolvedHosts,
} from "./feature_routing.js";
import {
  generateCaddyfile,
  generateFeatureCompose,
  generateFeatureEnv,
  generateSupergraphConfig,
  generateWorkspaceCompose,
  isFeatureComposeStale,
  loadWorkspaceEnvVars,
  onDemandServices,
  type RegistryConfig,
  refreshWorkspaceContext,
  routesWritten,
  writeServiceSecretEnvs,
} from "./generate.js";
import { load as loadGlobalConfig } from "./global_config.js";
import { reconcileGraduating } from "./graduate.js";
import { writeAgentStateHooks } from "./harness/claude/hooks_gen.js";
import { hooksAvailable } from "./harness/layout.js";
import { elapsedText, startHeartbeat } from "./heartbeat.js";
import { clusterDown, ensurePortForwardsHealthy, waitForForwards } from "./k8s.js";
import { sandboxLock } from "./locks.js";
import { recordEvent, runTag, timed } from "./metrics.js";
import { latestHandoff, type Note } from "./notes.js";
import { type RunResult, run } from "./proc.js";
import { workspaceServices } from "./registry_sync.js";
import { info, raw, success, warn } from "./reporter.js";
import { withStartRecord } from "./resources.js";
import {
  blockedOnPerson,
  type Cost,
  headCanWaitOut,
  type Lease,
  queueOrder,
  type Rank,
  STARVE_MS,
} from "./scheduler.js";
import { schedulerOp, waitingQueue } from "./scheduler_client.js";
import {
  dequeue,
  enqueue,
  featureCost,
  LOAD_WAIT_REASON,
  loadBudget,
  macLoadOver,
  readLeases,
  readQueue,
  requestAdmission,
  requeueFirst,
  reservedLeases,
  type Starting,
  serviceStarts,
  setupsCurrent,
  sweepVmLoadProbes,
  upServices,
  waiters,
  waitForSetupLoad,
} from "./scheduler_state.js";
import { getSecretsPath, loadSecrets, MCP_TOKEN_KEY, resolveSecrets } from "./secrets.js";
import {
  getAllSlots,
  getPortRange,
  getServicePort,
  getSlot,
  LABEL_FEATURE,
  LEGACY_LABEL_FEATURE,
  releaseSlot,
  requireLeasedSlot,
} from "./slots.js";
import { strategyFor } from "./strategies/index.js";
import { readAutonomous } from "./workspace_prompts.js";
import { commitRecord } from "./worktrees.js";

/**
 * The Claude layer's repair on every `up`. Each strategy repairs its own layer: jit
 * re-merges its hooks (a workspace created before a hook-template change otherwise
 * keeps the stale one), icm replaces any jit left with its own. Both rewrite
 * `.claude/settings.json` and its record when the rule set grew since init (SW-172
 * added one), and both files are tracked on the record branch, so what changed is
 * committed as `workspace create` commits, or the branch is left dirty (SW-356).
 */
export function refreshWorkspaceSettings(workspace: string): void {
  strategyFor(workspace).refresh(workspace);
  if (
    commitRecord(workspace, "chore: refresh Claude settings", [
      ".claude/settings.json",
      ".werkmeister/claude-permissions.json",
    ])
  ) {
    info("Committed the refreshed .claude/settings.json on the record branch");
  }
}

/** Everything `werkmeister feature up` computed, separated from how the CLI renders it. */
export interface UpResult {
  feature: string;
  slot: number;
  portRange: [number, number];
  /** The services this workspace runs locally; empty means all traffic goes to k8s. */
  localServices: string[];
  /** `https://<hostname>` for each local service Caddy terminates directly. */
  urls: string[];
  servicePorts: { service: string; port: number }[];
  /** The reserved slot was taken, so the compose files were rewritten for a new one. */
  regenerated: boolean;
  /** The compose file predated the current template or registry, so it was rewritten. */
  staleCompose: boolean;
  containersStarted: boolean;
  /** "skipped": Caddy was stopped and nothing in this workspace is routed (SW-42), or Docker didn't answer (SW-1712). */
  caddy: "reloaded" | "started" | "skipped";
  /** Queue position when the budget had no room: nothing was started (SW-181). */
  waiting?: number;
  /** With *waiting*: who holds the budget and what happens next (SW-675). */
  waitingNote?: string;
}

/**
 * Bring *feature* up: allocate its slot, start its containers, and point the
 * proxy at them. The k8s port-forwards are checked, and Caddy started, only when
 * a local service needs them (SW-42).
 *
 * *workspace* is passed in rather than resolved here: `resolveWorkspace` falls
 * back to the current directory, which is the caller's for an in-process caller
 * and so would silently point the dashboard at whatever it happened to be
 * running from. The CLI resolves it from argv and hands it over.
 *
 * Throws `NO_COMPOSE` when the workspace has no generated compose file,
 * `MISSING_SECRETS` when a secret this workspace's own services require is
 * absent, `SLOT_ALLOC` when no slot can be allocated, `FORWARDS_NEVER_READY`
 * when the forwards are restarted and their tunnels never reconnect, `HOST_LOAD`
 * when host load stays over budget before a setup service starts (SW-630), and
 * `COMPOSE_UP_FAILED` when `docker compose up` reports failure, `NOT_QUEUED` when *fromQueue* is set
 * and *feature* has left the waiting queue, and `INSIDE_OWN_CONTAINER` before any of it when run
 * inside *feature*'s own container.
 *
 * With no room in the budget it queues the feature instead and returns with
 * `waiting` set; *byPerson* (default: the workspace is not autonomous and no agent session runs it) may stop
 * working autonomous features to make room (SW-181); any start that doesn't fit
 * may stop features whose session is idle or waiting on a person (SW-546).
 */
export async function up(
  feature: string,
  workspace: string,
  opts: Parameters<typeof upUntimed>[2] = {},
): Promise<UpResult> {
  try {
    return await timed("workspace.up", workspace, () => upUntimed(feature, workspace, opts));
  } catch (e) {
    if (!opts.signal?.aborted) await routeFailedStart(e, workspace);
    throw e;
  }
}

async function upUntimed(
  feature: string,
  workspace: string,
  {
    signal,
    byPerson,
    fromQueue,
  }: {
    signal?: AbortSignal;
    byPerson?: boolean;
    /** The grant pass: start only while still queued, else throw `NOT_QUEUED` (SW-1110). */
    fromQueue?: boolean;
  } = {},
): Promise<UpResult> {
  const upStart = Date.now();
  refuseInsideOwnContainer(feature, "up");
  refusePaused(feature, workspace);
  migrateWorkspaceCompose(workspace);
  // SW-1155: compose.yml alone is missing when init found no free slot; prepareSlot writes it.
  if (
    !fs.existsSync(path.join(workspace, COMPOSE_FILE)) &&
    !fs.existsSync(path.join(workspace, ".env"))
  ) {
    throw new SandboxError(
      `No ${COMPOSE_FILE} found in workspace: ${workspace}\n` +
        "       Run 'werkmeister workspace init' first to generate it.",
      "NO_COMPOSE",
    );
  }

  // Config first because the proxy generation needs it, then fail on a missing
  // secret before any slot state is mutated or any container starts.
  info("Loading configuration...");
  const servicesConfig = workspaceServices(loadServices(), workspace);
  const config = { services: servicesConfig, ports: loadPorts() };
  const localServices = readServicesFromWorkspace(workspace);
  requireSecrets(servicesConfig, localServices, workspace);
  // Unlike compose, these files are fully generated, so rewriting them on every
  // `up` loses no hand-edits and picks up a rotated secret without init-workspace.
  writeServiceSecretEnvs(workspace, localServices, servicesConfig);

  refreshWorkspaceSettings(workspace);

  const { slot, regenerated, staleCompose } = await prepareSlot(
    feature,
    workspace,
    config,
    localServices,
  );
  const [portStart, portEnd] = getPortRange(slot);

  if (localServices.length) {
    // Before admission: a HOST_LOAD throw must not follow a preemption or a dequeue.
    await waitForSetupLoad(workspace, undefined);
    const waiting = await admitOrQueue(
      feature,
      workspace,
      byPerson ?? startsAsPerson(workspace),
      undefined,
      fromQueue,
    );
    if (waiting !== null) {
      // Unqueued: a re-up of a running feature, which keeps running and is rerun, not granted (SW-909).
      const queued = readWaiting(workspace);
      // A load wait ends when the load falls, not when a feature stops (SW-1236).
      const until =
        queued?.reason === LOAD_WAIT_REASON
          ? "it starts once the Mac's load falls"
          : "it starts when another feature stops";
      warn(
        queued
          ? `Waiting for capacity, position ${waiting} — ${until}`
          : `'${feature}' keeps running; no capacity yet to start the rest of its set`,
      );
      return {
        waitingNote: await capacityWait(feature, waiting, !!queued, featureCost(workspace)),
        feature,
        slot,
        portRange: [portStart, portEnd],
        localServices,
        urls: [],
        servicePorts: [],
        regenerated,
        staleCompose,
        containersStarted: false,
        caddy: "skipped",
        waiting,
      };
    }
  } else {
    // No admission to dequeue it, so a queued k8s-only feature would stay waiting and be re-upped on every grant (SW-245).
    await dequeue(feature);
    clearWaiting(workspace);
  }
  // Every `up`, not just on a slot change: the file is fully generated and
  // nothing reads it, and with no subgraph this removes a stale copy (#120).
  generateSupergraphConfig(feature, slot, localServices, config, workspace);

  // Unprefixed because it always has been — `raw` is what keeps the CLI's bytes
  // identical for a line that sits mid-sequence and so cannot move to the
  // command's summary block.
  raw(
    `\n  ${Colors.CYAN}Local services: ` +
      `${Colors.BOLD}${localServices.length ? localServices.join(", ") : "(none -- all via k8s)"}` +
      `${Colors.RESET}\n\n`,
  );

  const routers = loadFeatureRouters(servicesConfig);
  // Cluster fall-through routes through Caddy, so a cluster-backed workspace is routed too.
  const cluster = needsCluster(localServices, servicesConfig);
  const routed = cluster || localServices.some((s) => routers[s]);

  // Only a workspace that needs the cluster may inspect or restart the shared
  // forwarder: on 2026-10-18 a werkmeister-only `up` restarted it for everyone
  // while Kubernetes was being taken down (SW-42).
  if (cluster) {
    info("Checking k8s port-forwards...");
    // A restart returns when the container runs, not when its tunnels carry
    // traffic. Starting containers in that window is what produces a compose
    // dependency failure that never mentions a port-forward — so wait, and only
    // after a restart, leaving the healthy path costing exactly what it did.
    //
    // The two failures are deliberately not the same. A restart that *fails* may
    // just mean this machine runs no cluster, and a feature needing nothing from
    // one has always come up regardless, so it stays non-fatal and already
    // reported itself. Tunnels that never return after a successful restart mean
    // forwards this machine does run are broken; `waitForForwards` throws, which
    // says so far better than the compose error it replaces.
    if ((await ensurePortForwardsHealthy()) === "restarted") {
      await waitForForwards();
    }
  } else {
    info("No local service needs the cluster -- skipping k8s port-forwards");
  }

  let containersStarted = false;
  if (localServices.length) {
    requireSharedNetwork();
    info("Starting containers...");
    if (
      !(await withStartRecord(workspace, "up", () =>
        oneStartAt(feature, () => composeUpAsync(feature, signal)),
      )) &&
      (signal?.aborted || !(await startLeftCreated(feature, workspace, signal)))
    ) {
      throw new SandboxError(
        // Not "above": a grant runs this in another process, and its nudge carries this text (SW-861).
        `Failed to start containers: ${await startFailure(feature, workspace, servicesConfig, upServices(workspace), { signal })}`,
        "COMPOSE_UP_FAILED",
      );
    }
    containersStarted = true;
    // shortcut: one look as compose returns; a set still `starting` then logs nothing. Poll when those ups matter (SW-1172).
    // An empty list is a docker read that failed (it returns [] then), not a healthy set.
    const set = await getContainerStatus(feature);
    if (set.length && allSettled(set))
      recordEvent({
        event: "containers.healthy",
        workspace: path.basename(workspace),
        duration_ms: Date.now() - upStart,
        ...runTag(workspace),
      });
    // Up now: two admits return before the one that dequeues (Docker unreadable, a zero-cost start), and
    // a leftover entry keeps the hook saying "queued" over running containers (SW-863), as in restart().
    await dequeue(feature);
    clearWaiting(workspace);
    // Its stop is answered by this start; a later grant must not report it (SW-702). The grant claims it first.
    claimLastStop(workspace);
  } else {
    info("No local services to start -- routing entirely to k8s");
    const onDemand = onDemandServices(servicesConfig, localServices, workspace);
    if (onDemand.length)
      info(`start one with: werkmeister feature up --service <name> (${onDemand.join(", ")})`);
  }

  const branchCli = proxyLeftToInstalledCli();
  let caddySkip = branchCli ? "branch-cli" : sharedProxySkipReason();
  if (!branchCli) {
    info("Configuring reverse proxy...");
    if (!(await routesWritten(() => generateCaddyfile(null, config))))
      caddySkip = "routes not refreshed";
  }
  // Not gated on the Caddy skip below: the resolver is this machine's whichever Caddy serves (SW-341).
  await warnUnresolvedHosts(ingressHostnames(servicesConfig));

  let caddy: UpResult["caddy"];
  if (caddySkip) {
    info(`Caddy skipped (${caddySkip})`);
    caddy = "skipped";
  } else if (await isCaddyRunning()) {
    await reloadCaddy();
    caddy = "reloaded";
  } else if (routed) {
    info("Caddy not running -- starting it...");
    startCaddy();
    caddy = "started";
  } else {
    info("Caddy not running and nothing here is routed -- leaving it stopped");
    caddy = "skipped";
  }

  // Derivations, not rendering: they exist only inside the summary's
  // `console.log` today, which is why an in-process caller could never get at
  // the URL a feature is reachable on.
  const urls = localServices
    .map((s) => routers[s]?.hostname)
    .filter((h): h is string => Boolean(h))
    .map((h) => `https://${h}`);
  const servicePorts = [...localServices].sort().map((service) => {
    const svcDef = servicesConfig[service] ?? {};
    const offset = typeof svcDef === "object" && svcDef !== null ? (svcDef["port_offset"] ?? 0) : 0;
    return { service, port: getServicePort(slot, offset) };
  });

  return {
    feature,
    slot,
    portRange: [portStart, portEnd],
    localServices,
    urls,
    servicePorts,
    regenerated,
    staleCompose,
    containersStarted,
    caddy,
  };
}

/**
 * Allocate *feature*'s slot, preferring the one in `.env`, and write the compose
 * file when it is missing, the slot moved or the file predates the template or registry,
 * and the context file whenever it differs from a fresh render.
 *
 * Throws `SLOT_ALLOC` when no slot can be allocated.
 */
async function prepareSlot(
  feature: string,
  workspace: string,
  config: RegistryConfig,
  localServices: string[],
): Promise<{ slot: number; regenerated: boolean; staleCompose: boolean }> {
  info("Allocating feature slot...");
  const preferredSlot = readSlotFromWorkspace(workspace);
  // Never moves a leased slot (SW-169); SLOT_ALLOC names whoever sits on it.
  const slot = await requireLeasedSlot(feature, workspace, preferredSlot).catch(async (e) => {
    // SW-1170: on a fresh workspace this read as a failure while its install ran; why the daemon stalls is SW-1235.
    const busy =
      e instanceof SandboxError && e.code === "DAEMON_TIMEOUT" ? await runningSetups(feature) : [];
    if (!busy.length) throw e;
    throw new SandboxError(
      `${e.message} ${busy.join(", ")} is still installing dependencies (\`docker logs -f ${busy[0]}\`); ` +
        "run `werkmeister feature up` again once it exits.",
      "DAEMON_TIMEOUT",
    );
  });

  const [portStart, portEnd] = getPortRange(slot);
  info(`Slot ${slot} -> port range ${portStart}-${portEnd}`);

  const regenerated = preferredSlot !== null && slot !== preferredSlot;
  const missing = !fs.existsSync(path.join(workspace, COMPOSE_FILE));
  let staleCompose = false;
  if (regenerated || missing) {
    warn(
      missing
        ? `No ${COMPOSE_FILE} yet (init found no free slot) — generating it...`
        : `Slot changed (${preferredSlot} → ${slot}) — regenerating compose...`,
    );
    // The init writer, so the context file's ports follow the slot too (SW-1155); handed the
    // leased slot, so no second allocation can fail and leave no compose.yml (SW-1295).
    await generateWorkspaceCompose(
      feature,
      localServices.join(","),
      workspace,
      readEnvValue(workspace, "TEST_PATH"),
      undefined,
      "werkmeister feature up",
      slot,
    );
  } else {
    if (isFeatureComposeStale(feature, slot, localServices, config, workspace)) {
      // Rewritten, not just warned about: the file is fully generated, and a
      // template change (SW-32's idle containers) must reach existing workspaces
      // without a re-init. Hand-edits belong in the registry or workspace.yml.
      staleCompose = true;
      warn(`${COMPOSE_FILE} predates the current template or registry — regenerating...`);
      generateFeatureCompose(
        feature,
        slot,
        localServices,
        config,
        workspace,
        "werkmeister feature up",
      );
    }
    // compose.yml names no hosts, so a changed ingress.local_domain shows only here (SW-1477).
    const testPath = readEnvValue(workspace, "TEST_PATH");
    if (refreshWorkspaceContext(feature, slot, localServices.join(","), workspace, testPath)) {
      warn("werkmeister-context.md was out of date — rewrote it");
      // Tracked on the record branch, as refreshWorkspaceSettings' files are (SW-356).
      commitRecord(workspace, "chore: refresh werkmeister-context.md", [
        ".werkmeister/werkmeister-context.md",
      ]);
    }
  }
  return { slot, regenerated, staleCompose };
}

/**
 * Start one of *feature*'s services and wait for it, without the rest of `up`
 * (no Caddy, no port-forward check). The PR gate calls this for a repo with no
 * container running (SW-34). *service* may be outside the workspace's services:
 * compose.yml carries those behind the `on-demand` profile. *composeName* is
 * the gate's own render of a branch's settings (SW-118) when not compose.yml.
 *
 * *skipCurrentSetups* (the gate, SW-541) starts it `--no-deps` when its setup's install is
 * already current: compose would re-run it, and after an edit rebuild every package, while the
 * gate's own test command builds what it tests. `feature up --service` keeps the re-run, so a
 * service started alone after a pull gets a fresh dist/.
 *
 * Throws `INSIDE_OWN_CONTAINER`, `NO_COMPOSE`, `MISSING_SECRETS`, `SLOT_ALLOC`,
 * `NO_CAPACITY`, `NEVER_FITS`, `OWN_SET_FULL`, `HOST_LOAD` or `COMPOSE_UP_FAILED`.
 */
export async function startService(
  feature: string,
  workspace: string,
  service: string,
  composeName: string = COMPOSE_FILE,
  {
    skipCurrentSetups = false,
    park = false,
    grant = true,
    waitMs,
    noWait = false,
  }: {
    skipCurrentSetups?: boolean;
    park?: boolean;
    grant?: boolean;
    waitMs?: number;
    noWait?: boolean;
  } = {},
): Promise<void> {
  refuseInsideOwnContainer(feature, "pr gate");
  migrateWorkspaceCompose(workspace);
  const composePath = path.join(workspace, COMPOSE_FILE);
  if (!fs.existsSync(composePath) && !fs.existsSync(path.join(workspace, ".env"))) {
    throw new SandboxError(
      `No ${COMPOSE_FILE} found in workspace: ${workspace}\n` +
        "       Run 'werkmeister workspace init' first to generate it.",
      "NO_COMPOSE",
    );
  }
  const config = { services: workspaceServices(loadServices(), workspace), ports: loadPorts() };
  requireSecrets(config.services, [service], workspace);
  // compose refuses to start a service whose `.env.<svc>` is missing.
  writeServiceSecretEnvs(workspace, [service], config.services);
  await prepareSlot(feature, workspace, config, readServicesFromWorkspace(workspace));
  const noDeps =
    skipCurrentSetups && (await setupsCurrent(path.join(workspace, composeName), service));
  // Before admission, as in `up`: a HOST_LOAD throw must not follow a preemption.
  await waitForSetupLoad(workspace, noDeps ? [service] : serviceStarts(workspace, service));
  await admitServiceStart(feature, workspace, service, {
    noDeps,
    park,
    grant,
    noWait,
    ...(waitMs !== undefined && { waitMs }),
  });
  let started: boolean;
  try {
    requireSharedNetwork();
    const up = () =>
      oneStartAt(feature, () =>
        composeUpServiceAsync(feature, service, path.join(workspace, composeName), noDeps),
      );
    started = await withStartRecord(workspace, "gate", up);
    // Compose's wait ran out on a still-building install: once it exits 0, one more up starts the rest.
    // Inside the try: the grant below must follow this start too (SW-737).
    if (!started && (await setupsFinishedLate(feature, await getContainerStatus(feature))))
      started = await up();
  } finally {
    // Its admit reservation ends with the start, as `up`'s dequeue ends its (SW-907 review).
    await dequeue(feature);
    // After the start, not at admission: admission prices only running containers, so a grant before
    // it would hand a waiter the room this start is about to take (SW-737).
    if (grant) await grantIfQueued();
  }
  if (!started) {
    // A timed-out or cancelled up leaves the container Created, never started (SW-86).
    const state = (await getContainerStatus(feature)).find((c) => c.service === service)?.status;
    const why = await startFailure(
      feature,
      workspace,
      config.services,
      startChain(workspace, service),
      { requested: service },
    );
    throw new SandboxError(
      `Failed to start ${service}${state ? ` (left ${state})` : ""}: ${why}`,
      "COMPOSE_UP_FAILED",
    );
  }
}

/** One `docker compose up` of *feature* at a time: two on one project SIGTERM each other's containers (SW-1110). */
function oneStartAt<T>(feature: string, start: () => Promise<T>): Promise<T> {
  return sandboxLock(`start-${feature}`, () => withInstallNotice(feature, start));
}

const INSTALL_NOTICE_MS = 30_000;

/**
 * Runs *start*, saying once which setup container it waits on when one is still installing after
 * INSTALL_NOTICE_MS: a fresh worktree's install takes 10-25 min, and a silent wait read as a hang (SW-1170).
 */
async function withInstallNotice<T>(feature: string, start: () => Promise<T>): Promise<T> {
  const timer = setTimeout(async () => {
    const busy = await runningSetups(feature);
    if (busy.length)
      info(
        `Installing dependencies in ${busy.join(", ")} (a fresh worktree takes 10-25 min); ` +
          `\`docker logs -f ${busy[0]}\` follows it`,
      );
  }, INSTALL_NOTICE_MS);
  try {
    return await start();
  } finally {
    clearTimeout(timer);
  }
}

/** The names of *feature*'s setup containers still running; empty when Docker can't say. */
async function runningSetups(feature: string): Promise<string[]> {
  return (await getContainerStatus(feature).catch(() => []))
    .filter((c) => isOneShotService(c.service, c.role) && c.status === "running")
    .map((c) => c.name);
}

/**
 * The last lines of each of *failed*, *feature*'s setup containers that exited non-zero, for a failed
 * start's message: its dependents never start, and the cause was otherwise only in `docker logs` (SW-1012).
 * Empty when none failed.
 */
async function failedSetupLines(feature: string, failed: ContainerStatus[]): Promise<string> {
  const lines: string[] = [];
  for (const c of failed) {
    lines.push(`${c.name} exited ${c.exitCode}; its last lines:`);
    await containerLogs(
      await liveProject(feature),
      c.service,
      { follow: false, tail: 20, color: false },
      (line) => lines.push(`  ${line}`),
    );
  }
  return lines.length ? `\n${lines.join("\n")}` : "";
}

/**
 * The end of a failed start's message (SW-1648): the log of the container that failed, which can be a
 * dependency of *requested*, then what {@link failedSetupLines} finds, then an unreachable cluster that
 * one of the *starting* services needs.
 */
async function startFailure(
  feature: string,
  workspace: string,
  services: ServicesConfig,
  starting: string[],
  { requested, signal }: { requested?: string; signal?: AbortSignal } = {},
): Promise<string> {
  const all = await getContainerStatus(feature);
  // shortcut: a crash loop with no healthcheck reads as running between two crashes, so *requested* is named; compare restart counts if that recurs.
  const bad = all.filter(
    (c) => starting.includes(c.service) && !isOneShotService(c.service, c.role) && !allSettled([c]),
  );
  const failedSetups = all.filter(
    (c) => isOneShotService(c.service, c.role) && c.status === "exited" && c.exitCode !== 0,
  );
  // Those with nothing failed below them: the rest only wait, or are `exited` since an earlier stop.
  const roots = bad.filter(
    (c) =>
      !startChain(workspace, c.service)
        .slice(1)
        .some((dep) => [...bad, ...failedSetups].some((b) => b.service === dep)),
  );
  // One still `starting` may only be slow: named when nothing else, a setup container included, has failed.
  const failed =
    roots.find((c) => c.health !== "starting") ?? (failedSetups.length ? undefined : roots[0]);
  const state =
    failed && failed.service !== requested
      ? `${failed.service} is ${failed.status === "running" ? failed.health : failed.status}, `
      : "";
  const target = failed?.service ?? requested;
  const local = [...readServicesFromWorkspace(workspace), ...starting];
  const cluster =
    !signal?.aborted && needsCluster(local, services, starting) && (await clusterDown())
      ? "\nThe k8s cluster can't be reached, and a service in this start needs it. Turn Kubernetes on " +
        `(OrbStack: Settings > Kubernetes), wait for \`${K8S_FORWARDS_CONTAINER}\` to be healthy ` +
        "(`werkmeister infra connect --k8s` starts it), then rerun."
      : "";
  return `${state}\`werkmeister feature logs ${feature}${target ? ` ${target}` : ""}\` shows why${await failedSetupLines(feature, failedSetups)}${cluster}`;
}

const SERVICE_POLL_MS = 15_000;
// Past the 9-12 min waits seen in practice, under an agent session's 30 min background limit (SW-1529).
const SERVICE_WAIT_MS = 20 * 60_000;
/** Well under the shortest wait (SERVICE_WAIT_MS): a hold as long as the wait would release only on its last poll (SW-1115). */
const EXEC_HOLD_MS = 5 * 60_000;
/** One deadline for all of a `pr gate` / `pr open` run's service starts (SW-869): giving up drops the queue place, so wait longer in place rather than ask for a rerun. */
export const GATE_CAPACITY_WAIT_MS = 30 * 60_000;
/** The same for a detached run, which no session's time limit ends (SW-1626). Not endless: a start at the queue's head holds the others back. */
export const DETACHED_CAPACITY_WAIT_MS = 4 * 60 * 60_000;

/**
 * Admit starting *service* (and what compose starts with it) against the budget,
 * waiting in the queue up to *waitMs* (SW-540): since SW-342 these starts are the
 * only ones, so skipping admission here let a wave of 8 onto 12 cores. A fixed
 * poll, not a backoff: the queue is FIFO, so a sleeping head would idle freed room.
 *
 * Throws `NO_CAPACITY` when the wait is spent, `NEVER_FITS` at once when the start costs more than the whole budget,
 * and `OWN_SET_FULL` at once when it can't fit beside the feature's own containers (SW-1640).
 */
export async function admitServiceStart(
  feature: string,
  workspace: string,
  service: string,
  {
    sleep = delay,
    waitMs = SERVICE_WAIT_MS,
    noWait = false,
    noDeps = false,
    park = false,
    grant = true,
  }: {
    sleep?: (ms: number) => Promise<unknown>;
    waitMs?: number;
    /** `NO_CAPACITY` at the first poll without room, its own set left up (SW-1640). */
    noWait?: boolean;
    noDeps?: boolean;
    /** On timeout keep the queue place for a grant to start it (SW-701); never after a release. */
    park?: boolean;
    /** False inside a grant pass, which would otherwise wait on itself. */
    grant?: boolean;
  } = {},
): Promise<void> {
  const ownRunning = (await getContainerStatus(feature)).filter((c) => c.status === "running");
  const up = new Set(ownRunning.map((c) => c.service));
  const services = (noDeps ? [service] : serviceStarts(workspace, service)).filter(
    (s) => !up.has(s),
  );
  if (!services.length) return;
  // A queued whole start (a plain `up`, or a preemption) asks for more than this one: this replaces it (SW-1017).
  const queued = readWaiting(workspace);
  if (queued && !queued.services && (await waitingQueue()).includes(feature)) {
    await dequeue(feature);
    clearWaiting(workspace);
    info(`'${feature}' left the queue for its whole start; starting ${service} instead`);
  }
  // SW-1626: a person's containers stay up while it waits, and two such waits can each hold what the other needs.
  if (ownRunning.length && !readAutonomous(workspace))
    waitMs = Math.min(waitMs, GATE_CAPACITY_WAIT_MS);
  let starting: Starting = { services };
  let released: string[] = [];
  let admitted = false;
  let parked = false;
  // SW-1264: a line a minute while it waits, so a redirected log doesn't read as a stall.
  let latest: number | null = null;
  // The deadline's own clock (sleeps only), for "min left": a slow `admit` doesn't spend the wait.
  let spent = 0;
  let stopBeat = () => {};
  try {
    for (let waited = 0; ; waited += SERVICE_POLL_MS) {
      // Never byPerson: an agent's gate in a person's workspace must not stop another run's containers.
      let position = await admitOrQueue(feature, workspace, false, starting);
      if (position !== null) await refuseBesideOwnSet(feature, workspace, starting);
      // SW-1147: before the release, which would stop its own set for room no wait can free.
      const blocked = position === null ? [] : await personBlocked(feature, workspace, starting);
      // Not in a person's workspace: their running app must not go down because they asked for one more service.
      // Nor in the grant pass (SW-873): with no wait it would stop its own set and drop it, never parked.
      // Nor for a gate's look for room, which waits for nothing and keeps the set for its rows (SW-1640).
      if (
        position !== null &&
        !blocked.length &&
        grant &&
        !noWait &&
        ownRunning.length &&
        !released.length &&
        readAutonomous(workspace) &&
        // SW-1080: not under a running `docker exec` (another gate's row, an agent's tests): it would
        // get SIGTERM. Held for now; the next poll looks again. SW-1115: for EXEC_HOLD_MS at most, or an exec
        // that never ends (watch mode, a shell) holds the set for the whole wait.
        (waited >= EXEC_HOLD_MS ||
          !(await runningExecCommands(ownRunning.map((c) => c.name))).length)
      ) {
        // Release instead of hold (SW-675): two gates each holding core while waiting for one more
        // service deadlock a full budget. Stopped, not removed: one request then brings back the set.
        const by = `the capacity wait to start ${services.join(", ")} released it`;
        await stop(feature, { grant: false, by });
        released = ownRunning.map((c) => c.name);
        // Again without `asked`: nobody asked for it, so a later grant tells the session (SW-1080).
        // Best effort, as in stop(): a folder unseen from a container must not end the wait.
        try {
          writeLastStop(workspace, { at: new Date().toISOString(), why: by, killed: [] });
        } catch (e) {
          warn(`Could not record why '${feature}' stopped: ${(e as Error).message}`);
        }
        starting = { services: [...up, ...services], gate: true };
        info(`Stopped ${[...up].join(", ")} while waiting, so '${feature}' holds no capacity`);
        position = await admitOrQueue(feature, workspace, false, starting);
      }
      if (position === null) {
        // Admitted: restarting a released set below is no longer a wait (review).
        stopBeat();
        admitted = true;
        // Through compose, not by name: a db + app pair needs depends_on order and health waits (SW-686).
        if (
          released.length &&
          !(await composeUpServiceAsync(feature, [...up], path.join(workspace, COMPOSE_FILE), true))
        ) {
          const running = new Set(
            (await getContainerStatus(feature))
              .filter((c) => c.status === "running")
              .map((c) => c.name),
          );
          const stopped = released.filter((n) => !running.has(n));
          // SW-1431: name the service the wait was for; `up --wait` also fails on a health timeout after a start.
          throw new SandboxError(
            `Waited for capacity to start ${service}, then could not bring back ${[...up].join(", ")}, ` +
              "which the wait had stopped to make room: " +
              (stopped.length
                ? `still stopped: ${stopped.join(", ")}. The cause is capacity, not the change: rerun to retry`
                : // They run this branch's code, so a failed health wait may be the change's (review).
                  "all running again, but `docker compose up --wait` did not report them ready: " +
                  "check their health (`werkmeister feature logs`), then rerun") +
              " (`werkmeister feature up` starts the feature again).",
            "COMPOSE_UP_FAILED",
          );
        }
        // The set is back: its stop is over, and a later grant must not report it (SW-702).
        if (released.length) claimLastStop(workspace);
        return;
      }
      if (noWait || waited >= waitMs || blocked.length) {
        // A released set can't park: the grant would bring back *service*, not what it stopped.
        const waiting = park && !released.length ? readWaiting(workspace) : null;
        if (waiting) {
          writeWaiting(workspace, { ...waiting, parked: { service } });
          parked = true;
        }
        throw new SandboxError(
          `No capacity to start ${services.join(", ")} for '${feature}' ` +
            (blocked.length
              ? "without waiting: only a person can free the room "
              : `after ${Math.round(waitMs / 60_000)} min `) +
            `(queue position ${position})${parked ? "; it stays queued" : ""}.` +
            (released.length
              ? ` ${[...up].join(", ")} stayed stopped; \`werkmeister feature up\` starts the feature again.`
              : "") +
            `\n${await capacityWait(feature, position, parked, featureCost(workspace, starting.services))}`,
          "NO_CAPACITY",
        );
      }
      latest = position;
      spent = waited;
      if (!waited) {
        warn(
          // SW-734: say how a wait the person doesn't want ends.
          `Waiting for capacity to start ${services.join(", ")}: position ${position}, up to ${Math.round(waitMs / 60_000)} min. ` +
            "Stopping the command ends the wait; `pr gate` and `pr open` start no service the PR file's `skip_tests` names, " +
            "and with `--detach` they outlive a session's own time limit.\n" +
            (await capacityWait(
              feature,
              position,
              null,
              featureCost(workspace, starting.services),
            )),
        );
        // Wall-clock, not per poll: it also speaks during one slow daemon `admit` (a preemption, up to 15 min).
        stopBeat = startHeartbeat(
          (ms) =>
            `still waiting for capacity to start ${services.join(", ")}: queue position ${latest}, ` +
            `${elapsedText(ms)} so far, up to ${Math.max(0, Math.round((waitMs - spent) / 60_000))} min left`,
        );
      }
      await sleep(SERVICE_POLL_MS);
    }
  } finally {
    stopBeat();
    if (!admitted && !parked) {
      await dequeue(feature);
      clearWaiting(workspace);
    }
    // Room it released, or held as the queue head, is free now and no stop will grant it (SW-737).
    if (!admitted && grant) await grantIfQueued();
  }
}

/** Every started container settled: a setup exited 0, the rest running and healthy (or without a healthcheck). */
function allSettled(all: Awaited<ReturnType<typeof getContainerStatus>>): boolean {
  return all
    .filter((c) => c.status !== "created")
    .every((c) =>
      c.status === "exited"
        ? c.exitCode === 0
        : c.status === "running" &&
          !isOneShotService(c.service, c.role) &&
          c.health !== "starting" &&
          c.health !== "unhealthy",
    );
}

/**
 * After compose gave up (its 20 min ran out), start the containers of a plain `up` it left Created, never
 * started, as `docker start` did by hand (SW-973). Only once every other container has settled: a setup
 * exited 0, the rest running and not still `starting`. A running install or a failed one is what its
 * dependents wait on by design, so compose's failure stands (false). Throws naming any that won't start.
 */
async function startLeftCreated(
  feature: string,
  workspace: string,
  signal?: AbortSignal,
): Promise<boolean> {
  let all = await getContainerStatus(feature);
  if (await setupsFinishedLate(feature, all, signal)) {
    if (signal?.aborted) return false;
    all = await getContainerStatus(feature);
  }
  // An on-demand service a failed `--service` start left Created was never priced for this `up`.
  const plain = new Set(upServices(workspace));
  const created = all.filter((c) => c.status === "created" && plain.has(c.service));
  if (!created.length || !allSettled(all)) return false;
  const names = created.map((c) => c.name);
  const stuck: string[] = [];
  for (const name of names) {
    try {
      await docker().getContainer(name).start();
    } catch {
      stuck.push(name);
    }
  }
  if (stuck.length)
    throw new SandboxError(
      `docker compose gave up with ${stuck.join(", ")} left Created, and starting it failed. ` +
        `\`docker start ${stuck.join(" ")}\` starts it by hand; \`werkmeister feature logs ${feature}\` shows why.`,
      "COMPOSE_UP_FAILED",
    );
  warn(`docker compose gave up with ${names.join(", ")} left Created; started it directly`);
  return true;
}

// shortcut: a setup whose log is unchanged for 10 min counts as stuck, and there is no overall cap, so a log that
// keeps changing (a retry counter) waits forever; raise the 10 min if a quiet build step outlasts it, add a cap if one loops.
const SETUP_STALL_MS = 10 * 60_000;

/**
 * After compose gave up (its 20 min ran out), wait out *feature*'s setup containers that still run: a fresh
 * worktree's install and build can outlast compose's wait (SW-1159). *all* is the status compose left.
 * True once each has exited 0; false when none was running, one failed, or its log stopped changing.
 */
async function setupsFinishedLate(
  feature: string,
  all: ContainerStatus[],
  signal?: AbortSignal,
): Promise<boolean> {
  const busyIn = (set: ContainerStatus[]) =>
    set.filter((c) => isOneShotService(c.service, c.role) && c.status === "running");
  let busy = busyIn(all);
  if (!busy.length) return false;
  info(
    `docker compose gave up waiting, but ${busy.map((c) => c.name).join(", ")} is still installing; waiting for it`,
  );
  let last = "";
  let changed = Date.now();
  while (busy.length) {
    // A cancelled `up` stops waiting, so nothing starts after the person said stop.
    if (signal?.aborted) return false;
    const lines: string[] = [];
    try {
      await containerLogs(
        await liveProject(feature),
        (busy[0] as ContainerStatus).service,
        { follow: false, tail: 1, color: false },
        (line) => lines.push(line),
      );
    } catch {
      // Unreadable logs count as unchanged, so a dead Docker ends the wait at the stall cap.
    }
    if (lines.join("\n") !== last) {
      last = lines.join("\n");
      changed = Date.now();
    } else if (Date.now() - changed >= SETUP_STALL_MS) {
      const name = (busy[0] as ContainerStatus).name;
      warn(
        `${name} wrote nothing for 10 min; giving up on it: \`docker logs ${name}\` shows where it stopped`,
      );
      return false;
    }
    // The global timer, not timers/promises: a test fakes this wait.
    await new Promise((resolve) => setTimeout(resolve, SERVICE_POLL_MS));
    all = await getContainerStatus(feature);
    busy = busyIn(all);
  }
  return all.every((c) => !isOneShotService(c.service, c.role) || c.exitCode === 0);
}

/** A grant pass when anyone waits: room can free without a release, and only a grant starts a whole-feature waiter (SW-737). */
async function grantIfQueued(): Promise<void> {
  if (readQueue().length) await grantWaitersQuietly();
}

const gib = (b: number) => `${(b / 2 ** 30).toFixed(1)} GiB`;
const cpus = (n: number) => `${Number(n.toFixed(1))} CPUs`;

export const RANK_WORD: Record<Rank, string> = {
  idle: "idle",
  "human-check": "waiting on a person",
  working: "working",
  person: "a person's workspace",
};

/** A running lease for a person to read: `name (3 CPUs, 0.8 GiB, idle, run in flight)`. */
export function describeLease(l: Lease): string {
  return `${l.feature} (${cpus(l.cost.cpus)}, ${gib(l.cost.memory)}, ${RANK_WORD[l.rank]}${l.busy ? ", run in flight" : ""})`;
}

/**
 * Throws `OWN_SET_FULL` when *starting* can't fit beside what *feature* itself and the shared infra hold,
 * whoever else stops: a gate waited 26 min for room its own containers held (SW-1640).
 */
async function refuseBesideOwnSet(
  feature: string,
  workspace: string,
  starting: Starting,
): Promise<void> {
  const running = runningLeases() ?? [];
  // With nothing of its own up, a start over the budget is NEVER_FITS, and one held up by infra alone is a wait.
  if (!running.some((l) => l.feature === feature)) return;
  const held = running
    .filter((l) => l.feature === feature || l.feature === "infra")
    .reduce((a, l) => ({ cpus: a.cpus + l.cost.cpus, memory: a.memory + l.cost.memory }), {
      cpus: 0,
      memory: 0,
    });
  const need = featureCost(workspace, starting.services);
  const budget = await loadBudget();
  if (held.cpus + need.cpus <= budget.cpus && held.memory + need.memory <= budget.memory) return;
  // Its own install still runs: its room comes back when it exits.
  if ((await runningSetups(feature)).length) return;
  // Only what the budget caps, as capacityWait has it.
  const size = (c: Cost) =>
    [
      ...(Number.isFinite(budget.cpus) ? [cpus(c.cpus)] : []),
      ...(Number.isFinite(budget.memory) ? [gib(c.memory)] : []),
    ].join(", ");
  throw new SandboxError(
    `${starting.services.join(", ")} can't fit beside what '${feature}' already runs: it needs ${size(need)}, ` +
      `its own containers and the shared infra already hold ${size(held)}, and that is over the budget of ${size(budget)}. ` +
      "No wait can end that. Ways out: give the Docker VM more memory (or raise `budget:` in ~/.werkmeister/config.yaml); " +
      "for `pr gate` and `pr open`, name a service in the PR file's `skip_tests` with the reason; " +
      `or stop what runs now (\`werkmeister feature stop ${feature}\`).`,
    "OWN_SET_FULL",
  );
}

/** The holders only a person can free when nothing else could make room for *starting* (SW-1147). */
async function personBlocked(
  feature: string,
  workspace: string,
  starting: Starting,
): Promise<Lease[]> {
  const running = runningLeases() ?? [];
  return blockedOnPerson(
    await loadBudget(),
    running,
    feature,
    featureCost(workspace, starting.services),
    reservedLeases(running, feature),
  );
}

/**
 * Who holds the budget, the head *feature* waits behind, and what happens next: the same lines for a
 * queued `up` and a timed-out service start (SW-675). *stays*: still queued, so the grant starts it;
 * null: a service start only beginning its wait, so nothing about the exit (SW-1529).
 */
export async function capacityWait(
  feature: string,
  position: number,
  stays: boolean | null,
  need: Cost,
): Promise<string> {
  const leases = runningLeases();
  const running = leases ?? [];
  // Admission also counts admitted starts not yet running (SW-907 review).
  const reserved = reservedLeases(running, feature);
  const holders = [
    ...(leases?.map(describeLease) ?? ["unknown, Docker can't be read"]),
    ...reserved.map((l) => `${l.feature} (${cpus(l.cost.cpus)}, ${gib(l.cost.memory)}, starting)`),
  ];
  const lines = [
    `running: ${holders.join(", ") || "nothing werkmeister started, so no workspace holds the budget"}`,
  ];
  // What is asked against what is free, so a too-big request reads apart from a busy host (SW-763).
  const budget = await loadBudget();
  // An unread Docker would show as all free.
  if (leases && Number.isFinite(budget.memory)) {
    const used = [...running, ...reserved].reduce(
      (a, l) => ({ cpus: a.cpus + l.cost.cpus, memory: a.memory + l.cost.memory }),
      { cpus: 0, memory: 0 },
    );
    // CPUs only when budget.cpus caps them: by default load gates them, not the budget (SW-992).
    const capped = Number.isFinite(budget.cpus);
    lines.push(
      `this start needs ${capped ? `${cpus(need.cpus)}, ` : ""}${gib(need.memory)}; free ` +
        `${capped ? `${cpus(Math.max(0, budget.cpus - used.cpus))}, ` : ""}${gib(Math.max(0, budget.memory - used.memory))} ` +
        `of the budget's ${capped ? `${cpus(budget.cpus)}, ` : ""}${gib(budget.memory)}`,
    );
  }
  const load = macLoadOver();
  if (load)
    lines.push(
      `host load ${load.load.toFixed(1)} is over ${load.limit} (budget.host_load_mac): every start waits for it to fall; budget.host_load_mac: 0 turns it off`,
    );
  const head = position > 1 ? queueOrder(waiters(readQueue(), running))[0] : undefined;
  if (head && head.feature !== feature) {
    const ws = readLeases()[head.feature]?.workspace;
    const need = ws ? featureCost(ws, readWaiting(ws)?.services) : null;
    lines.push(
      `behind ${head.feature}${need ? ` (needs ${cpus(need.cpus)}, ${gib(need.memory)})` : ""}` +
        // A parked head never holds (SW-701), nor one only a person's stop could fit (SW-903).
        (head.waitedMs >= STARVE_MS && !head.parked && headCanWaitOut(budget, running, head)
          ? `, which has waited ${Math.round(head.waitedMs / 60_000)} min and gets the next free room`
          : ""),
    );
  }
  const blocked = blockedOnPerson(budget, running, feature, need, reserved);
  for (const l of blocked)
    lines.push(
      `${l.feature}: answer its question, or stop it from the pane (werkmeister feature stop ${l.feature}).`,
    );
  if (stays !== null)
    lines.push(
      stays
        ? "It starts by itself when room frees, however long that takes, and the session is told to continue. Exit 75: queued, not a failure."
        : blocked.length
          ? "Exit 75: no capacity, not a failure of the change. Rerun the same command once one of these is answered or stopped."
          : "Exit 75: no capacity yet, not a failure of the change. Rerun the same command; nothing to ask a person.",
    );
  // Never *feature* itself: a re-up of a running one waits here too, and its own stop frees nothing for it (SW-909).
  const others = running.filter((l) => l.feature !== feature);
  if (others.length && others.every((l) => l.rank === "person" && !l.graced))
    lines.push(
      `Only a person can free room: werkmeister feature stop ${others.map((l) => l.feature).join(" or ")}.`,
    );
  return lines.join("\n");
}

/** Throws `COMPOSE_UP_FAILED` when the external network every feature compose joins can't be made. */
function requireSharedNetwork(): void {
  if (!ensureSharedNetwork()) {
    throw new SandboxError("Could not create the werkmeister-shared network", "COMPOSE_UP_FAILED");
  }
}

/** The value of *key* in the workspace's `.env`, unquoted; "" when it or the file is missing. */
function readEnvValue(workspace: string, key: string): string {
  return readEnvFile(path.join(workspace, ".env"))[key] ?? "";
}

/** Read WERKMEISTER_SLOT from <workspace>/.env. */
function readSlotFromWorkspace(workspace: string): number | null {
  const value = readEnvValue(workspace, "WERKMEISTER_SLOT");
  const n = Number(value);
  return value !== "" && Number.isInteger(n) ? n : null;
}

/**
 * Reads the services a workspace runs: the `SERVICES` list in its `.env`, which
 * `werkmeister workspace init` writes. Runs in-process and only reads that file.
 *
 * @param workspace - Absolute path of the workspace folder.
 * @returns The service names, in file order. Empty when the `.env` or its
 *   `SERVICES` line is missing.
 *
 * @example
 * ```ts
 * import { readServicesFromWorkspace, resolveWorkspaceDir } from "werkmeister-core/sdk";
 *
 * const dir = await resolveWorkspaceDir("my-workspace");
 * console.log(readServicesFromWorkspace(dir)); // e.g. ["api", "web"]
 * ```
 */
export function readServicesFromWorkspace(workspace: string): string[] {
  return readEnvValue(workspace, "SERVICES")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s);
}

/**
 * Fail before slot allocation or `composeUp` when a secret key required by this
 * workspace's own services is missing or empty, so it surfaces as a clear,
 * value-free message instead of an opaque runtime error deep in container logs.
 */
function requireSecrets(
  servicesConfig: Record<string, any>,
  localServices: string[],
  workspace: string,
): void {
  const secretsPath = getSecretsPath();
  const { missing } = resolveSecrets(
    loadSecrets(secretsPath),
    servicesConfig,
    localServices,
    loadWorkspaceEnvVars(workspace),
  );
  if (missing.length) {
    const others = missing.filter((m) => !m.endsWith(` / ${MCP_TOKEN_KEY}`));
    const fixes: string[] = [];
    if (others.length < missing.length)
      fixes.push(
        "Run `werkmeister infra connect`: it starts the werkmeister daemon, which writes the token to " +
          `${path.join(path.dirname(secretsPath), "mcp-token")}, where ${MCP_TOKEN_KEY} is read from. Then retry.`,
      );
    if (others.length)
      fixes.push(
        `Run \`werkmeister machine setup\` to write a template to ${secretsPath}, ` +
          `then fill in ${fixes.length ? others.join(", ") : "the missing values"} (or pin them under ` +
          "`env_vars:` in .werkmeister/workspace.yml).",
      );
    // The first line alone is what the PR gate quotes (pr_lifecycle.ts).
    throw new SandboxError(
      [`Missing required secret(s) in ${secretsPath}: ${missing.join(", ")}`, ...fixes].join(
        "\n       ",
      ),
      "MISSING_SECRETS",
    );
  }
}

/**
 * True when this process runs inside *feature*'s own container: every
 * workspace container exports `WERKMEISTER_FEATURE`, and Docker writes `/.dockerenv`.
 * Reads the caller's env about *itself*.
 */
export function insideOwnContainer(
  feature: string,
  env: NodeJS.ProcessEnv = process.env,
  dockerenv = "/.dockerenv",
): boolean {
  return env.WERKMEISTER_FEATURE === feature && fs.existsSync(dockerenv);
}

/**
 * Compose recreates, stops or removes the container this process runs in, so
 * the verb dies mid-sequence with exit 137 — `down` before it releases the
 * slot (#198). Another feature's containers are safe to drive from here.
 */
function refuseInsideOwnContainer(feature: string, verb: string): void {
  if (insideOwnContainer(feature)) {
    throw new SandboxError(
      `'werkmeister ${verb}' is running inside ${feature}'s own container, which it would ` +
        "recreate or stop and so kill itself.\n" +
        `       Run it from the host: cd to the workspace and run 'werkmeister ${verb}'.`,
      "INSIDE_OWN_CONTAINER",
    );
  }
}

/** A feature that was running, and the slot it keeps while stopped. */
export interface StopResult {
  feature: string;
  /** null: it held no slot, and the stop only took its queued start out of the queue (SW-1017). */
  slot: number | null;
}

/** What `werkmeister internal session-end` knows when a SessionEnd hook runs it (#231). */
export interface IdleStopInput {
  /** FEATURE from the workspace `.env`. */
  feature: string | undefined;
  /** The directory holding that `.env`. */
  workspaceRoot: string;
  /** The ending session's `session_id` from the hook's stdin. */
  sessionId: string | null;
  /** The hook's stdin `reason`. */
  reason: string | null;
  /** `CLAUDE_CODE_ENTRYPOINT` (undocumented; `sdk-*` for `claude -p` and SDK runs). */
  entrypoint: string | null;
}

// `/clear` and `/resume` end a session but the same process carries on in the next one.
const _CONTINUING_REASONS = new Set(["clear", "resume"]);

/** An open harness session in a workspace, from the hooks' liveness record (SW-182). */
export interface LiveSession {
  sessionId: string;
  status: "busy" | "idle";
  /** Epoch ms of the last status change. */
  statusUpdatedAt: number;
  /** Parked on a question or plan prompt for a person; a permission prompt is mid-turn (SW-910, SW-919). */
  asking: boolean;
}

/** The open sessions in *workspaceRoot*, as Werkmeister's hooks recorded them. */
export function liveSessions(workspaceRoot: string, now = Date.now()): LiveSession[] {
  return (
    Object.entries(readSessions(workspaceRoot, now))
      // `last` is the newest hook; older records have only `at`, when the status began.
      .map(([sessionId, s]) => ({
        sessionId,
        status: s.status,
        statusUpdatedAt: Date.parse(s.last ?? s.at),
        asking: s.ask !== undefined && s.ask.kind !== "permission",
      }))
      // readSessions keeps idle records and asks of any age; a day-silent one isn't open.
      .filter((s) => now - s.statusUpdatedAt < STALE_SESSION_MS)
  );
}

/** Ids of the sessions in *workspaceRoot* other than *sessionId*. */
export function otherLiveSessions(workspaceRoot: string, sessionId: string | null): string[] {
  return liveSessions(workspaceRoot)
    .map((s) => s.sessionId)
    .filter((id) => id !== sessionId);
}

/** A feature with running containers, from their compose labels. */
export interface RunningFeature {
  feature: string;
  workspace: string;
  /** Each running container's `State.StartedAt`, epoch ms. */
  startedAt: number[];
  /** Σ `HostConfig.MemoryReservation`, bytes. */
  memory: number;
  /** Σ `HostConfig.NanoCPUs`, cores. */
  cpus: number;
  /** `docker exec`s running in its containers now (`.ExecIDs`: Docker drops an exec when it exits). */
  execs: number;
  /** Each running container's compose service, where labelled. */
  services: string[];
}

export interface IdleInput {
  minutes: number;
  now: number;
  running: RunningFeature[];
  sessions: (
    workspace: string,
  ) => (Pick<LiveSession, "status" | "statusUpdatedAt"> & { asking?: boolean })[];
  /** Someone waits for capacity: then a session parked on a person past the cutoff is reclaimable (SW-675). */
  queued?: boolean;
  /** Epoch ms the gate last ran `docker exec` in *workspace*, or null. */
  lastExec: (workspace: string) => number | null;
  /** Epoch ms a "continue" was left in *workspace*'s resume-nudge.json, undelivered; null when none. */
  nudgedAt?: (workspace: string) => number | null;
}

/** Why a running feature is not idle, or null when it is. */
function busyReason(f: RunningFeature, input: IdleInput, cutoff: number): string | null {
  // A test run or probe in its container is work in flight, whatever the session record says (SW-856).
  if (f.execs) return "docker exec running";
  // An open session that has sat idle past the cutoff does not count (SW-39 D3), nor, while others
  // queue, one that has waited on a person that long: its status stays busy through the ask (SW-675).
  const recent = (s: { statusUpdatedAt: number }) => (s.statusUpdatedAt ?? Infinity) > cutoff;
  const active = input
    .sessions(f.workspace)
    .some((s) => (s.asking && input.queued ? recent(s) : s.status !== "idle" || recent(s)));
  if (active) return "session active";
  // A grant's "continue" left within the cutoff: the session hasn't acted on these containers yet (SW-1024).
  // Bounded like a container start, so a session that never takes it (closed, asking, no mod) is still reaped.
  if ((input.nudgedAt?.(f.workspace) ?? 0) > cutoff && input.sessions(f.workspace).length)
    return "continue not yet delivered";
  if (f.startedAt.some((t) => t > cutoff)) return `started < ${input.minutes} min ago`;
  if ((input.lastExec(f.workspace) ?? 0) > cutoff) return `gate ran < ${input.minutes} min ago`;
  return null;
}

/** The features nothing has used for `input.minutes` (SW-39). Never `infra`. */
export function idleFeatures(input: IdleInput): string[] {
  const cutoff = input.now - input.minutes * 60_000;
  return input.running
    .filter((f) => f.feature !== "infra" && !busyReason(f, input, cutoff))
    .map((f) => f.feature);
}

/** `overrides.idle_stop_minutes` from the global config; 30 when unset, 0 turns the reaper off. */
export function idleStopMinutes(): number {
  const v = (loadGlobalConfig()["overrides"] as Record<string, unknown> | undefined)?.[
    "idle_stop_minutes"
  ];
  return Number.isInteger(v) && (v as number) >= 0 ? (v as number) : 30;
}

/** `overrides.stalled_idle_minutes` / `stalled_wait_minutes` (SW-1007) / `stalled_tool_minutes` (SW-1037) in ms; 30, 30, 90 min when unset or not a whole number ≥ 1. */
export function stalledAfterMs(): { idleMs: number; waitMs: number; toolMs: number } {
  const o = loadGlobalConfig()["overrides"] as Record<string, unknown> | undefined;
  const ms = (v: unknown, fallback = 30) =>
    (Number.isInteger(v) && (v as number) >= 1 ? (v as number) : fallback) * 60_000;
  return {
    idleMs: ms(o?.["stalled_idle_minutes"]),
    waitMs: ms(o?.["stalled_wait_minutes"]),
    toolMs: ms(o?.["stalled_tool_minutes"], 90),
  };
}

/** The gate's `docker exec` marker (SW-39), touched by `runGate`. */
export function lastExecMarker(workspaceRoot: string): string {
  return path.join(dotDir(workspaceRoot), "last-exec");
}

/**
 * SW-1213: there, and beaten with the exec marker, only while `runGate` runs: the plugin's Stop guard
 * holds its proposed-item prompt until the gate ends. `last-exec` can't say that: it outlives the gate.
 */
// shortcut: one marker per workspace, so of two gates running at once the first to end removes it; write the run id and remove only its own if that shows.
export function gateRunningMarker(workspaceRoot: string): string {
  return path.join(dotDir(workspaceRoot), "gate-running");
}

/** Three of `runGate`'s 60 s beats, as in the plugin's gate-running.ts: an older marker is a killed gate's. */
const GATE_STALE_MS = 3 * 60_000;

function mtimeMs(p: string): number | null {
  try {
    return fs.statSync(p).mtimeMs;
  } catch {
    return null;
  }
}

/** Whether a gate is running in *workspaceRoot*: stopping its containers now would fail its rows. */
export const gateRunning = (workspaceRoot: string): boolean =>
  Date.now() - (mtimeMs(gateRunningMarker(workspaceRoot)) ?? 0) < GATE_STALE_MS;

const LABEL_WORKDIR = "com.docker.compose.project.working_dir";

/** Running feature containers grouped by feature; null when docker cannot be read. */
export function runningFeatures(
  runCmd: (cmd: string[]) => RunResult = (cmd) => run(cmd, { capture: true, timeout: 20 }),
): RunningFeature[] | null {
  try {
    // One `ps` per label set: docker ANDs repeated label filters.
    const list = new Set<string>();
    for (const label of [LABEL_FEATURE, LEGACY_LABEL_FEATURE]) {
      const ids = runCmd(["docker", "ps", "-q", "--filter", `label=${label}`]);
      if (ids.status !== 0) return null;
      for (const id of ids.stdout.split("\n").filter(Boolean)) list.add(id);
    }
    if (!list.size) return [];
    const feature = `or (index .Config.Labels "${LABEL_FEATURE}") (index .Config.Labels "${LEGACY_LABEL_FEATURE}")`;
    // `.ExecIDs` is nil with no exec in flight, and `len` of it fails the whole inspect (SW-972).
    // `NanoCPUs`, the CLI's own name: the API's `NanoCpus` makes it read the raw reply, where a field the engine
    // leaves out (kiri: MemoryReservation) fails the whole inspect too (SW-1617).
    const fmt = `{{${feature}}}\t{{index .Config.Labels "${LABEL_WORKDIR}"}}\t{{.State.StartedAt}}\t{{.HostConfig.MemoryReservation}}\t{{.HostConfig.NanoCPUs}}\t{{if .ExecIDs}}{{len .ExecIDs}}{{else}}0{{end}}\t{{index .Config.Labels "com.docker.compose.service"}}`;
    const inspect = runCmd(["docker", "inspect", "--format", fmt, ...list]);
    if (inspect.status !== 0) {
      // A container removed since the `ps` fails the inspect, which still prints the others (SW-1617).
      const errors = inspect.stderr.split("\n").filter((l) => l.trim());
      if (!errors.length || !errors.every((l) => /^error: no such object: /i.test(l))) return null;
    }
    const byFeature = new Map<string, RunningFeature>();
    for (const line of inspect.stdout.split("\n").filter(Boolean)) {
      const [feature, workspace, started, memory, nanoCpus, execs, service] = line.split("\t");
      if (!feature || !workspace) continue;
      const f = byFeature.get(feature) ?? {
        feature,
        workspace,
        startedAt: [],
        memory: 0,
        cpus: 0,
        execs: 0,
        services: [],
      };
      f.startedAt.push(Date.parse(started));
      f.memory += Number(memory) || 0;
      f.cpus += (Number(nanoCpus) || 0) / 1e9;
      f.execs += Number(execs) || 0;
      // `index` prints "<no value>" for a missing label.
      if (service && service !== "<no value>") f.services.push(service);
      byFeature.set(feature, f);
    }
    return [...byFeature.values()];
  } catch {
    return null; // no docker binary, or it timed out
  }
}

export interface StopIdleOptions {
  /** Only this feature. */
  only?: string;
  now?: number;
  run?: (cmd: string[]) => RunResult;
  stop?: (feature: string, opts: { why: string }) => Promise<unknown>;
  /** Override for whether anyone waits for capacity; default: the queue file. */
  queued?: boolean;
}

/**
 * `werkmeister internal reap <minutes>` and the `watchPrs` reaper (SW-39): stop each
 * feature nothing has used for *minutes*. One line per running feature; never
 * throws, so a watch pass is never failed by it.
 */
export async function stopIdle(
  minutes: number,
  opts: StopIdleOptions = {},
): Promise<{ ok: boolean; lines: string[] }> {
  const runCmd = opts.run ?? ((cmd) => run(cmd, { capture: true, timeout: 20 }));
  const found = runningFeatures(runCmd);
  if (!found) return { ok: true, lines: ["docker unavailable — nothing reaped"] };
  const running = found.filter((f) => !opts.only || f.feature === opts.only);
  if (!running.length) return { ok: true, lines: ["no running feature containers"] };
  const now = opts.now ?? Date.now();
  const input: IdleInput = {
    minutes,
    now,
    running,
    sessions: (ws) => liveSessions(ws, now),
    lastExec: (ws) => mtimeMs(lastExecMarker(ws)),
    nudgedAt: (ws) => mtimeMs(nudgePath(ws)),
    queued: opts.queued ?? readQueue().length > 0,
  };
  const cutoff = input.now - minutes * 60_000;
  const lines: string[] = [];
  let ok = true;
  for (const f of running) {
    const why =
      f.feature === "infra"
        ? "shared infra"
        : insideOwnContainer(f.feature)
          ? "running inside its own container"
          : busyReason(f, input, cutoff);
    if (why) {
      lines.push(`${f.feature}: kept (${why})`);
      continue;
    }
    const asking = input.sessions(f.workspace).some((s) => s.asking);
    try {
      await (opts.stop ?? stop)(f.feature, { why: `idle ≥ ${minutes} min` });
      lines.push(
        asking
          ? `${f.feature}: stopped (waiting on a person ≥ ${minutes} min, others queued)`
          : `${f.feature}: stopped (idle ≥ ${minutes} min)`,
      );
    } catch (e) {
      ok = false;
      lines.push(`${f.feature}: stop failed — ${(e as Error).message}`);
    }
  }
  return { ok, lines };
}

/**
 * The feature `stop --if-idle` should stop, or null to leave it running. Never
 * `infra`: it is shared by every workspace.
 */
export function idleStopFeature(input: IdleStopInput): string | null {
  const { feature, workspaceRoot, sessionId, reason, entrypoint } = input;
  if (!feature || feature === "infra") return null;
  if (reason && _CONTINUING_REASONS.has(reason)) return null;
  // A headless turn ends its "session" every turn; the next turn needs the containers.
  if (entrypoint?.startsWith("sdk")) return null;
  // SW-1708: this session handed its run on; the new one may not have registered yet.
  if (handedOverFrom(workspaceRoot, sessionId)) return null;
  if (otherLiveSessions(workspaceRoot, sessionId).length) return null;
  // SW-1603: a detached gate outlives its session. What it leaves up when it ends, the idle reaper stops.
  if (gateRunning(workspaceRoot)) return null;
  // A live whole-feature wait: its containers are already stopped, and a plain stop would drop the queued
  // start (SW-1017, SW-1033). A left-over waiting.json (out of the queue) does not hold the stop.
  const w = readWaiting(workspaceRoot);
  if (w && !w.services && !leftOver(workspaceRoot)) return null;
  return feature;
}

/** A feature that was running, and the slot its restarted containers reuse. */
export interface RestartResult {
  feature: string;
  slot: number;
}

const GRANTED_NUDGE =
  "Capacity freed: this workspace's containers are up. Continue where you left off.";

/**
 * The granted session's nudge. Preemption stops on-demand containers too, and the grant's `up` starts
 * only the default set, so name each one left stopped and how to start it (SW-840).
 */
async function grantedNudge(feature: string, last: LastStop | null): Promise<string> {
  const stopped = (await getContainerStatus(feature)).filter(
    (c) => c.status !== "running" && !isOneShotService(c.service, c.role),
  );
  // Say why it was down at all (SW-702): nothing else tells the session who stopped it.
  const why =
    last && !last.asked
      ? `Werkmeister had stopped it (${last.why})` +
        (last.killed.length
          ? `, killing ${last.killed.map((c) => `\`${c}\``).join(", ")}: rerun them`
          : "") +
        ". "
      : "";
  if (!stopped.length) return why + GRANTED_NUDGE;
  return (
    `${why}Capacity freed: this workspace started, but these containers are still stopped: ${stopped.map((c) => c.name).join(", ")}. ` +
    // Not an unconditional step: a start before `pr open` waited on capacity for nothing (SW-1424).
    "`werkmeister pr gate` and `pr open` start what their tests need by themselves; run " +
    `${stopped.map((c) => `\`werkmeister feature up --service ${c.service}\``).join(", ")} ` +
    "only before a manual test or exercise run that needs one. Continue where you left off."
  );
}

/**
 * Every running feature as the scheduler sees it, read from Docker now (never a
 * pid: `up` exits once containers start). Longest-inactive first, so ties in
 * preemption go to the feature nothing has touched longest. Null when Docker
 * can't be read.
 *
 * A non-autonomous workspace is a person's and is never preempted, unless its
 * session is parked on a question or plan prompt (SW-546); a permission prompt is mid-turn (SW-910).
 * Nor is the shared infra.
 */
export function runningLeases(runCmd?: (cmd: string[]) => RunResult): Lease[] | null {
  const found = runningFeatures(runCmd);
  if (!found) return null;
  // At least two of the gate's 60 s heartbeats: idle_stop_minutes 0 (reaper off) made every gate preemptable (SW-745).
  const gateCutoff = Date.now() - Math.max(idleStopMinutes(), 2) * 60_000;
  // Its session's record predates the start, so a grant's next head took it for idle and stopped it (SW-989).
  const holdCutoff = Date.now() - STARVE_MS;
  const { toolMs } = stalledAfterMs();
  return found
    .map((f) => {
      const sessions = readSessions(f.workspace);
      const state = agentOf(sessions, Date.now(), toolMs);
      // A permission prompt is mid-turn, often on a `docker exec` into this feature: it ranks as its turn (SW-910).
      const prompted = Object.values(sessions).some((s) => s.ask?.kind === "permission");
      // The oldest start: a crash-looping container restarts on its own and must not hold its feature forever.
      const justStarted = f.startedAt.length > 0 && Math.min(...f.startedAt) > holdCutoff;
      // A live turn uses its containers, whatever an ask in another record says: agentOf puts asks first (SW-1490).
      const liveTurn = Object.values(sessions).some(
        (s) => s.status === "busy" && !s.ask && !sessionGone(s),
      );
      // A person's question under STARVE_MS: a quick answer mid-stage costs no restart (SW-1490).
      const waitsOnPerson = state?.agent === "needs-you" && !prompted && !justStarted && !liveTurn;
      const graced =
        waitsOnPerson &&
        !readAutonomous(f.workspace) &&
        Date.now() - Date.parse(state?.at ?? "") < STARVE_MS;
      const rank: Rank =
        f.feature === "infra"
          ? "person"
          : waitsOnPerson && !graced
            ? "human-check"
            : !readAutonomous(f.workspace)
              ? "person"
              : state?.agent === "working" || liveTurn || prompted || justStarted
                ? "working"
                : "idle";
      // A running `docker exec` (a session's test run, not only the gate's) is never stopped (SW-856).
      const paused = readPaused(f.workspace) !== null;
      const lastExec = mtimeMs(lastExecMarker(f.workspace)) ?? 0;
      // Waiting on a person: last-exec outlives its gate, so only a live gate's beat counts, and an exec
      // only until the ask is STARVE_MS old; then it yields to a start that needs the room (SW-1488).
      const busy =
        paused ||
        (rank === "human-check"
          ? lastExec > Date.now() - 2 * 60_000 ||
            (f.execs > 0 && Date.now() - Date.parse(state?.at ?? "") < STARVE_MS)
          : f.execs > 0 || lastExec > gateCutoff);
      // Admission prices compose; a container started with no or lower limits read as free (SW-907).
      const declared = f.services.length
        ? featureCost(f.workspace, f.services)
        : { memory: 0, cpus: 0 };
      const lease: Lease = {
        feature: f.feature,
        ...(graced && { graced }),
        cost: {
          memory: Math.max(f.memory, declared.memory),
          cpus: Math.max(f.cpus, declared.cpus),
        },
        rank,
        busy,
        ...(paused && { paused }),
        ...(f.services.length && { services: f.services }),
      };
      return { lease, at: state ? Date.parse(state.at) : 0 };
    })
    .sort((a, b) => a.at - b.at)
    .map((x) => x.lease);
}

/**
 * Whether a plain `up` here may stop working features: a person's workspace, not an agent in it. Claude
 * Code sets CLAUDECODE=1 in its Bash tool, so an agent's start there admits as an agent (SW-738).
 */
export function startsAsPerson(workspace: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return !readAutonomous(workspace) && !env["CLAUDECODE"];
}

/** Null when *feature* may start now (after any preemption); else its queue position. */
export function admitOrQueue(
  feature: string,
  workspace: string,
  byPerson: boolean,
  starting?: Starting,
  fromQueue?: boolean,
): Promise<number | null> {
  return schedulerOp(
    "admit",
    { feature, workspace, byPerson, starting, fromQueue },
    () => admitOrQueueHere(feature, workspace, byPerson, starting, fromQueue),
    // Preemption stops the victims' containers first.
    15 * 60_000,
  );
}

async function admitOrQueueHere(
  feature: string,
  workspace: string,
  byPerson: boolean,
  starting?: Starting,
  fromQueue?: boolean,
): Promise<number | null> {
  const running = runningLeases();
  // Docker unreadable: let compose up report it rather than queue on a guess.
  if (running === null) return null;
  const budget = await loadBudget();
  const decision = await requestAdmission(
    feature,
    workspace,
    byPerson,
    running,
    budget,
    starting,
    fromQueue,
  );
  if (decision.kind === "never-fits") {
    const { cost } = decision;
    const gib = (b: number) => `${(b / 2 ** 30).toFixed(1)} GiB`;
    const over =
      cost.cpus > budget.cpus
        ? `cost ${cost.cpus.toFixed(1)} CPUs > budget ${budget.cpus}; raise the engine's CPUs or budget.cpus`
        : `cost ${gib(cost.memory)} memory > budget ${gib(budget.memory)}; raise the engine's memory or budget.memory`;
    throw new SandboxError(
      `'${feature}' can never fit the budget${starting ? ` to start ${starting.services.join(", ")}` : ""}: ` +
        `${over} in ~/.werkmeister/config.yaml, or start fewer services.`,
      "NEVER_FITS",
    );
  }
  if (decision.kind === "wait") return decision.position;
  if (decision.kind === "preempt") {
    for (const victim of decision.victims) {
      const victimWs = readLeases()[victim]?.workspace || workspaceForFeature(victim);
      try {
        // stop, not pause: a paused container keeps its memory.
        await stop(victim, { grant: false, why: `preempted to make room for '${feature}'` });
      } catch (e) {
        // A failed stop can still have killed it (SW-738): queue it to come back, and wait rather than
        // start over budget; this start had the head's turn, so it keeps it. A victim that still runs
        // stays out of the queue, or the hook holds its agent over live containers (SW-831).
        const stillRuns = (await getContainerStatus(victim)).some((c) => c.status === "running");
        if (victimWs && !stillRuns) await enqueue(victim, victimWs);
        warn(
          `Could not stop '${victim}' to make room (${(e as Error).message}); waiting instead` +
            (stillRuns ? `, and '${victim}' keeps running` : ""),
        );
        // A re-up of a running feature waits unqueued, as requestAdmission has it (SW-909).
        if (!starting && running.some((l) => l.feature === feature)) return 1;
        return requeueFirst(feature, workspace, starting);
      }
      if (victimWs) await enqueue(victim, victimWs);
      const why = running.find((l) => l.feature === victim)?.rank;
      recordEvent({
        event: "queue.preempt",
        workspace: path.basename(victimWs || victim),
        feature: victim,
        rank: why ?? "idle",
        for: feature,
        ...runTag(victimWs ?? ""),
      });
      info(
        `Stopped '${victim}' to make room: its session is ` +
          `${why === "human-check" ? "waiting on a person" : why === "working" ? "working" : "idle"} ` +
          "(preemption; budget.preempt: false turns it off)",
      );
    }
  }
  return null;
}

/**
 * Start each queued feature that fits now, first come first served.
 * Each started one's live session gets a "continue". Returns those started.
 */
export function grantWaiters(): Promise<string[]> {
  return schedulerOp("grant", {}, grantHere, 15 * 60_000);
}

// One grant at a time in this process: two at once would both start the queue head.
let granting: Promise<unknown> = Promise.resolve();
function grantHere(): Promise<string[]> {
  const next = granting.then(grantWaitersNow, grantWaitersNow);
  granting = next.catch(() => {});
  return next;
}

/** The daemon's side of a client's release (SW-185 D3): start waiters without holding the caller. */
export function grantInBackground(): number {
  const queued = readQueue().length;
  if (queued) void grantHere().catch((e: Error) => warn(`Waiting queue: ${e.message}`));
  return queued;
}

/**
 * The daemon's minute tick (SW-1236): a grant pass once the Mac's load is under its limit and a waiter was
 * queued for that load. No release comes to start such a waiter, and grants otherwise run only on a release.
 * Returns whether it granted.
 */
export function grantAfterLoadDrop(grant: () => number = grantInBackground): boolean {
  if (macLoadOver()) return false;
  const held = readQueue().some((f) => {
    const ws = readLeases()[f]?.workspace;
    return !!ws && readWaiting(ws)?.reason === LOAD_WAIT_REASON;
  });
  if (held) grant();
  return held;
}

async function grantWaitersNow(): Promise<string[]> {
  const started: string[] = [];
  for (const feature of readQueue()) {
    // A lease pruned by a process that can't see the folder must not cost the waiter its start (SW-848).
    const workspace = readLeases()[feature]?.workspace || workspaceForFeature(feature);
    if (!workspace) {
      // No folder to nudge in: say it here, at least (SW-873).
      warn(`'${feature}' left the waiting queue: its workspace can't be found`);
      await dequeue(feature);
      continue;
    }
    // Before up(), which drops the record on any start, so only this grant's nudge reports it (SW-702).
    const last = claimLastStop(workspace);
    try {
      const waiting = readWaiting(workspace);
      if (waiting?.parked) {
        if (await startParked(feature, workspace, waiting.parked.service)) {
          started.push(feature);
          if (liveSessions(workspace).length)
            writeNudge(workspace, await grantedNudge(feature, last));
        }
        continue;
      }
      // A service start's own poll admits it; `up` would start the wrong set and dequeue it.
      if (waiting?.services) continue;
      let r: UpResult;
      try {
        r = await up(feature, workspace, { byPerson: false, fromQueue: true });
      } catch (e) {
        // A direct start (a gate's, a person's `up`) took its place after this pass read the queue (SW-1110).
        if (e instanceof SandboxError && e.code === "NOT_QUEUED") continue;
        // One waiter's failed re-up (HOST_LOAD, NO_COMPOSE, ...) must not end the pass for the rest (SW-737).
        const message = `Could not start '${feature}' from the waiting queue: ${(e as Error).message}`;
        warn(message);
        // Admission already dropped it (never fits, or a start that failed after admit): only its session can act (SW-682, SW-848).
        if (!readQueue().includes(feature)) {
          clearWaiting(workspace);
          // A never-fits rerun would fail the same way; its message already says what to change.
          const neverFits = e instanceof SandboxError && e.code === "NEVER_FITS";
          writeNudge(
            workspace,
            neverFits
              ? message
              : `${message}\nIt left the queue: run \`werkmeister feature up\` to queue it again.`,
          );
        }
        continue;
      }
      // Backfill (SW-675): a later waiter may fit; admission itself holds the room for a starved head.
      if (r.waiting !== undefined) continue;
      started.push(feature);
      if (liveSessions(workspace).length) writeNudge(workspace, await grantedNudge(feature, last));
    } finally {
      // Still waiting: the grant that starts it reports the stop.
      if (last && !started.includes(feature) && readQueue().includes(feature))
        writeLastStop(workspace, last);
    }
  }
  return started;
}

/**
 * A parked `--service` start (SW-701), as `feature up --service` runs it, without its wait: no room
 * parks it again in place. False when it did not start.
 */
async function startParked(feature: string, workspace: string, service: string): Promise<boolean> {
  try {
    await startService(feature, workspace, service, COMPOSE_FILE, {
      park: true,
      waitMs: 0,
      grant: false, // this is the grant pass: another would wait on it
    });
  } catch (e) {
    await routeFailedStart(e, workspace, service);
    // No room keeps it parked; any other way out of the queue its session must hear (SW-873).
    if (
      !(e instanceof SandboxError && e.code === "NO_CAPACITY") ||
      !readQueue().includes(feature)
    ) {
      const message = `Could not start '${feature}' ${service} from the waiting queue: ${(e as Error).message}`;
      warn(message);
      // Its session was told it continues once started; it must hear that it won't (SW-701 review).
      writeNudge(workspace, message);
    }
    return false;
  }
  // startService skips Caddy, as `feature up --service` does before its own reload (SW-338).
  await reloadProxy({ hosts: serviceHosts(workspace, service) }).catch((e: Error) =>
    warn(`Proxy not reloaded for '${feature}': ${e.message}`),
  );
  return true;
}

/**
 * After a release: a client hands the queue to the daemon and returns; the
 * daemon, or a client without one, starts waiters here. Never fails the stop
 * or down that freed the room.
 */
async function grantWaitersQuietly(): Promise<void> {
  try {
    const handedOff = await schedulerOp<number | null>("grant-later", {}, async () => null);
    if (handedOff !== null) {
      if (handedOff) info(`The daemon will start the next waiting feature (${handedOff} waiting)`);
      return;
    }
    for (const f of await grantHere()) success(`Started '${f}' from the waiting queue`);
  } catch (e) {
    warn(`Could not start the next waiting feature: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Take *feature* out of the capacity queue and clear its waiting.json; false when it was not queued. */
async function dropQueuedStart(feature: string): Promise<boolean> {
  if (!readQueue().includes(feature)) return false;
  await dequeue(feature);
  const workspace = readLeases()[feature]?.workspace || workspaceForFeature(feature);
  if (workspace) clearWaiting(workspace);
  return true;
}

/**
 * What a session hears when werkmeister stopped its containers under these commands (SW-856):
 * they died with them (exit 137), so the session reruns them rather than reading a test failure.
 */
export function killedNudge(why: string, killed: string[]): string {
  return (
    `Werkmeister stopped this workspace's containers (${why}) while these ran in them: ` +
    `${killed.map((c) => `\`${c}\``).join(", ")}. They were killed (exit 137), not failed: start the ` +
    "containers with `werkmeister feature up` (`--service <name>` for an on-demand one), then rerun them."
  );
}

/**
 * Record a stop someone asked for (SW-1581): the PR gate reads a killed row with no stop on record as out of
 * memory. With none of *containers* up it takes nothing down, and the record of the stop that did stays.
 */
function recordAskedStop(
  workspace: string,
  containers: ContainerStatus[],
  why: string,
  part = false,
): void {
  if (!containers.some((c) => ["running", "paused"].includes(c.status))) return;
  const names = part && { containers: containers.map((c) => c.name) };
  const at = new Date().toISOString();
  writeLastStop(workspace, { at, why, killed: [], asked: true, ...names });
}

/** {@link recordAskedStop} for a verb about to take *feature*, or its *service* alone, down (SW-1603). Best effort. */
async function recordTakedown(feature: string, why: string, service?: string): Promise<void> {
  const workspace = workspaceForFeature(feature);
  if (!workspace) return;
  try {
    const all = await getContainerStatus(feature);
    const going = service ? all.filter((c) => c.service === service) : all;
    recordAskedStop(workspace, going, why, !!service);
  } catch (e) {
    warn(`Could not record why '${feature}' goes down: ${(e as Error).message}`);
  }
}

/** The `by` of the SessionEnd hook's stop, sent through the daemon or run locally. */
export const AUTO_STOP = "the session's auto-stop: its last session ended";

/**
 * Stop *feature*'s containers, leaving them and its slot in place so
 * `restart`/`up` can resume it.
 *
 * *why* marks a stop nobody in the workspace asked for; *by* names who asked for any other (SW-1603).
 *
 * Throws `NOT_RUNNING` when the feature holds no slot and is not queued (queued only: it leaves the
 * queue and returns `slot: null`), and `COMPOSE_STOP_FAILED` when a container fails to stop.
 */
export async function stop(
  feature: string,
  {
    grant = true,
    why,
    by = "a `feature stop`",
  }: { grant?: boolean; why?: string; by?: string } = {},
): Promise<StopResult> {
  refuseInsideOwnContainer(feature, "stop");
  // A person's or agent's own stop also ends its queued start (SW-1017). Not preemption's or the reaper's
  // (*why*), which requeue it or never queued it, nor a gate's release (no grant), which keeps its place.
  const dropped = grant && !why && (await dropQueuedStart(feature));
  // A start queued before it ever ran holds no slot: leaving the queue is the whole stop.
  if (dropped && (await getSlot(feature)) === null) {
    info(`'${feature}' left the waiting queue; it had not started`);
    await grantWaitersQuietly();
    return { feature, slot: null };
  }
  const slot = await requireSlot(feature);
  const workspace = workspaceForFeature(feature);
  if (workspace) {
    const containers = await getContainerStatus(feature);
    // Best effort: a folder gone, or unseen from a container (SW-860), must not block the stop.
    try {
      if (why) {
        // Nobody in the workspace asked: name what it kills to the session (SW-856).
        const killed = await runningExecCommands(
          containers.filter((c) => c.status === "running").map((c) => c.name),
        );
        writeLastStop(workspace, { at: new Date().toISOString(), why, killed });
        if (killed.length) writeNudge(workspace, killedNudge(why, killed));
      } else recordAskedStop(workspace, containers, by);
    } catch (e) {
      warn(`Could not tell '${feature}' why it stopped: ${(e as Error).message}`);
    }
  }

  info(`Stopping containers for '${feature}' (slot ${slot})...`);
  if (!(await composeStop(feature))) {
    throw new SandboxError(`Failed to stop containers for '${feature}'`, "COMPOSE_STOP_FAILED");
  }

  if (grant) await grantWaitersQuietly();
  return { feature, slot };
}

/**
 * Restart *feature*'s containers in place.
 *
 * Throws `NOT_RUNNING` when the feature holds no slot, `PAUSED` while it is
 * paused, and `COMPOSE_RESTART_FAILED` when a container fails to restart.
 */
export async function restart(feature: string): Promise<RestartResult> {
  refuseInsideOwnContainer(feature, "restart");
  const slot = await requireSlot(feature);

  const workspace = workspaceForFeature(feature);
  refusePaused(feature, workspace);
  if (workspace) {
    const containers = await getContainerStatus(feature);
    // Best effort, as in stop().
    try {
      recordAskedStop(workspace, containers, "a `feature restart`");
    } catch (e) {
      warn(`Could not record the restart of '${feature}': ${(e as Error).message}`);
    }
  }
  info(`Restarting containers for '${feature}' (slot ${slot})...`);
  const restarted = workspace
    ? await withStartRecord(workspace, "restart", () => composeRestart(feature))
    : await composeRestart(feature);
  if (!restarted) {
    throw new SandboxError(
      `Failed to restart containers for '${feature}'`,
      "COMPOSE_RESTART_FAILED",
    );
  }
  // Running again, so no longer waiting: a queue entry left here held its session over live containers (SW-713).
  await dequeue(feature);
  if (workspace) clearWaiting(workspace);

  return { feature, slot };
}

/** Containers running while the session is held would undo the pause: Resume is the way back. */
function refusePaused(feature: string, workspace: string | null): void {
  if (workspace && readPaused(workspace)) {
    throw new SandboxError(`'${feature}' is paused; Resume it first`, "PAUSED");
  }
}

function workspaceOrThrow(feature: string): string {
  const workspace = workspaceForFeature(feature);
  if (!workspace) {
    throw new SandboxError(`No workspace folder for '${feature}'`, "NO_WORKSPACE");
  }
  return workspace;
}

const statusOf = (e: unknown) => (e as { statusCode?: number }).statusCode;
const daemonMessage = (e: unknown) =>
  (e as { json?: { message?: string } }).json?.message ?? (e as Error).message;

export interface PauseResult {
  feature: string;
  slot: number;
  containers: string[];
}

/**
 * Freeze *feature*'s running containers and hold its Claude session (SW-70).
 *
 * The record is written before the first freeze, so the hook gate holds the
 * session before it can see a frozen container and try to fix it. A partial
 * failure keeps the record, so Resume undoes what did freeze.
 *
 * Throws `NOT_RUNNING`, `NO_WORKSPACE`, `ALREADY_PAUSED` or `COMPOSE_PAUSE_FAILED`.
 */
export async function pause(feature: string): Promise<PauseResult> {
  const ws = workspaceForFeature(feature);
  return ws ? timed("workspace.pause", ws, () => pauseUntimed(feature)) : pauseUntimed(feature);
}

async function pauseUntimed(feature: string): Promise<PauseResult> {
  refuseInsideOwnContainer(feature, "pause");
  const slot = await requireSlot(feature);
  const workspace = workspaceOrThrow(feature);
  if (readPaused(workspace)) {
    throw new SandboxError(`'${feature}' is already paused`, "ALREADY_PAUSED");
  }
  const live = await projectContainers(await liveProject(feature), undefined, { all: false });
  if (live === null)
    throw new SandboxError("docker not found / not running", "COMPOSE_PAUSE_FAILED");
  const containers = dependencyOrder(live.filter((c) => c.state === "running")).map((c) => c.name);

  // A workspace from before SW-46 has no agent-state hook, and so no gate.
  if (hooksAvailable(workspace)) writeAgentStateHooks(workspace);
  writePaused(workspace, {
    at: new Date().toISOString(),
    containers,
    was_working:
      agentOf(readSessions(workspace), Date.now(), stalledAfterMs().toolMs)?.agent === "working",
  });

  info(`Pausing ${containers.length} container(s) for '${feature}' (slot ${slot})...`);
  const failed: string[] = [];
  for (const name of [...containers].reverse()) {
    try {
      await docker().getContainer(name).pause();
    } catch (e) {
      // 409: already paused, which is the goal.
      if (statusOf(e) !== 409) failed.push(`${name}: ${daemonMessage(e)}`);
    }
  }
  if (failed.length) {
    throw new SandboxError(`docker pause failed: ${failed.join("; ")}`, "COMPOSE_PAUSE_FAILED");
  }
  success(`Paused '${feature}': its Claude session is held until Resume`);
  return { feature, slot, containers };
}

/**
 * What resuming a paused workspace brought back: the containers it unpaused or
 * restarted, and whether its agent was mid-turn when paused.
 * {@link resumeAndNudge} returns it, plus how the session was told to continue.
 * The SDK has no bare `resume`: it would leave an agent that was mid-turn
 * waiting, so resume through `resumeAndNudge` or `runWorkspaceAction("resume")`.
 *
 * @example
 * ```ts
 * import { resumeAndNudge, type ResumeResult } from "werkmeister-core/sdk";
 *
 * const r: ResumeResult = await resumeAndNudge(
 *   "my-workspace",
 *   "/Users/me/features/my-workspace",
 *   "my-workspace",
 * );
 * const missing = r.containers.filter((c) => c.did === "missing").map((c) => c.name);
 * if (missing.length) console.warn(`Gone since the pause: ${missing.join(", ")}`);
 * ```
 */
export interface ResumeResult {
  /** The feature that was resumed. */
  feature: string;
  /** Absolute path of the feature's workspace folder. */
  workspace: string;
  /** Each container Pause froze, in pause order; one already running is left out. */
  containers: {
    /** Docker container name. */
    name: string;
    /** `started` when it had been stopped meanwhile; `missing` when it no longer exists. */
    did: "unpaused" | "started" | "missing";
  }[];
  /** True when the agent was mid-turn at pause time, so its session should be told to continue. */
  wasWorking: boolean;
}

/**
 * Bring back exactly the containers Pause froze, then release the session. One
 * stopped meanwhile (■ Stop, the idle reaper) is started; telling the session to
 * continue is the caller's job (`resumeAndNudge` in sandbox.ts).
 *
 * Throws `NO_WORKSPACE`, `NOT_PAUSED` or `COMPOSE_RESUME_FAILED`.
 */
export async function resume(feature: string): Promise<ResumeResult> {
  const ws = workspaceForFeature(feature);
  return ws ? timed("workspace.resume", ws, () => resumeUntimed(feature)) : resumeUntimed(feature);
}

async function resumeUntimed(feature: string): Promise<ResumeResult> {
  refuseInsideOwnContainer(feature, "resume");
  const workspace = workspaceOrThrow(feature);
  const rec = readPaused(workspace);
  if (!rec) throw new SandboxError(`'${feature}' is not paused`, "NOT_PAUSED");

  info(`Resuming ${rec.containers.length} container(s) for '${feature}'...`);
  const containers: ResumeResult["containers"] = [];
  for (const name of rec.containers) {
    const c = docker().getContainer(name);
    try {
      const { State } = await c.inspect();
      if (State.Paused) {
        await c.unpause();
        containers.push({ name, did: "unpaused" });
      } else if (!State.Running) {
        await c.start();
        containers.push({ name, did: "started" });
      }
    } catch (e) {
      if (statusOf(e) !== 404) {
        throw new SandboxError(
          `docker resume ${name} failed: ${daemonMessage(e)}`,
          "COMPOSE_RESUME_FAILED",
        );
      }
      warn(`${name} is gone; nothing to resume`);
      containers.push({ name, did: "missing" });
    }
  }
  // Last, so the session never wakes into a frozen container.
  clearPaused(workspace);
  success(`Resumed '${feature}'`);
  return { feature, workspace, containers, wasWorking: rec.was_working };
}

/** A feature that has been torn down, and the slot it gave back. */
export interface DownResult {
  feature: string;
  /** null when the feature held no slot — torn down anyway; see `down`. */
  slot: number | null;
  /** false when `docker compose down` failed: its containers may still exist. */
  containersRemoved: boolean;
}

/**
 * Tear *feature* down: leave its k8s intercepts, remove its containers, and
 * release its slot.
 *
 * Unlike `stop`/`restart`, a missing slot is not an error — a half-torn-down
 * feature still has containers and generated files worth removing, so this
 * warns and cleans up anyway, and reports the slot as null.
 *
 * Does not touch the reverse proxy: `werkmeister feature down --all-features` tears down N
 * features and reloads once, so the reload is `reloadProxy`, sequenced by the
 * caller. Does not read or print workspace notes either — that is a TTY prompt
 * loop, which §11 of the migration design keeps out of the library.
 */
export async function down(
  feature: string,
  opts: { removeVolumes?: boolean; signal?: AbortSignal } = {},
): Promise<DownResult> {
  // An orphan project has no folder left to name the event after.
  const ws = workspaceForFeature(feature);
  return ws
    ? timed("workspace.down", ws, () => downUntimed(feature, opts))
    : downUntimed(feature, opts);
}

async function downUntimed(
  feature: string,
  { removeVolumes = false, signal }: { removeVolumes?: boolean; signal?: AbortSignal } = {},
): Promise<DownResult> {
  refuseInsideOwnContainer(feature, "down");
  // Best-effort, and before composeDown: leaveFeatureIntercepts resolves the
  // workspace from compose labels on the still-running containers.
  try {
    const { leaveFeatureIntercepts, releaseIdleTelepresence } = await import("./telepresence.js");
    const left = leaveFeatureIntercepts(feature);
    if (left.length) {
      info(`Left k8s intercept(s): ${left.join(", ")}`);
    }
    await releaseIdleTelepresence(left);
  } catch (exc) {
    // teardown must never block on telepresence
    warn(`Could not clean up k8s intercepts: ${exc instanceof Error ? exc.message : String(exc)}`);
  }

  // Before the teardown: workspaceForFeature reads the containers' labels first.
  const workspace = workspaceForFeature(feature);
  const slot = await getSlot(feature);
  if (slot === null) {
    warn(`Feature '${feature}' does not have an allocated slot`);
    warn("It may already be stopped. Cleaning up anyway...");
  }

  info("Stopping containers...");
  if (removeVolumes) {
    info("Per-feature Docker volumes will be removed");
  }
  await recordTakedown(feature, "a `feature down`");
  // A failed teardown still releases the slot rather than stranding it, but
  // it is said out loud: the caller's summary otherwise reads as success.
  const containersRemoved = await composeDownAsync(feature, { removeVolumes, signal });
  if (!containersRemoved) {
    warn(`Containers for '${feature}' may still exist -- see the docker compose output above`);
  }

  // Before the slot goes: the lease names the workspace whose waiting.json to clear (SW-1017).
  await dropQueuedStart(feature);
  info("Releasing feature slot...");
  await releaseSlot(feature);
  // Tearing down ends a pause, and a wait: there is nothing left to resume or start.
  if (workspace) {
    clearPaused(workspace);
    clearWaiting(workspace);
    fs.rmSync(nudgePath(workspace), { force: true });
  }

  await grantWaitersQuietly();
  return { feature, slot, containersRemoved };
}

/**
 * What {@link removeService} did: the service that now routes to Kubernetes,
 * what the feature still runs locally, and what happened to its containers and
 * the proxy.
 *
 * @example
 * ```ts
 * import { removeService, type RemoveResult } from "werkmeister-core/sdk";
 *
 * const r: RemoveResult = await removeService("my-feature", "api");
 * console.log(r.containersStopped ? "nothing local left" : `still local: ${r.remaining.join(", ")}`);
 * ```
 */
export interface RemoveResult {
  /** The feature the service was dropped from. */
  feature: string;
  /** The service that now falls back to k8s. */
  removed: string;
  /** The feature's surviving local services, sorted. */
  remaining: string[];
  /** True when nothing local was left, so the containers were stopped rather than restarted. */
  containersStopped: boolean;
  /** False when Caddy was not running, so only the Caddyfile was rewritten, or when Docker gave no answer, so it was left as it was. */
  proxyReloaded: boolean;
}

// `NOT_LOCAL` replaces an early return, so the CLI catches it to print the same
// warning and local-services line it always did; that is why the message
// carries no list.
/**
 * Stops running one service locally in a running feature, so its traffic goes
 * to the Kubernetes cluster instead. Regenerates the feature's compose, env and
 * supergraph files, restarts its containers (or stops them when nothing local
 * is left), and re-points the Caddy proxy. Runs in-process and talks to Docker
 * directly.
 *
 * @param feature - The feature name (a running workspace's stack).
 * @param service - A service the feature runs locally.
 * @returns What changed: see {@link RemoveResult}.
 * @throws {@link SandboxError} with code `NOT_RUNNING` when the feature is not
 *   up, or `NOT_LOCAL` when it does not run *service* locally.
 *
 * @example
 * ```ts
 * import { removeService, SandboxError } from "werkmeister-core/sdk";
 *
 * try {
 *   const { remaining } = await removeService("my-feature", "api");
 *   console.log(`api now routes to k8s; local: ${remaining.join(", ") || "none"}`);
 * } catch (e) {
 *   if (e instanceof SandboxError && e.code === "NOT_LOCAL") console.log("api was not local");
 *   else throw e;
 * }
 * ```
 */
export async function removeService(feature: string, service: string): Promise<RemoveResult> {
  // shortcut: renders the registry's view, not the branch fragment's (SW-337), because no
  // workspace path reaches here; the next `up` sees the compose as stale and re-renders it.
  // Pass the workspace in, as `up` does, if a removed service must keep branch settings.
  const config = { services: loadServices(), ports: loadPorts() };

  const slot = await requireSlot(feature);
  const remaining = [...((await getAllSlots())[feature]?.services ?? [])];

  if (!remaining.includes(service)) {
    throw new SandboxError(
      `Service '${service}' is not running locally for '${feature}'`,
      "NOT_LOCAL",
    );
  }

  remaining.splice(remaining.indexOf(service), 1);
  info(`Removed '${service}' from local services -- will fall back to k8s`);

  info("Regenerating configuration files...");
  generateFeatureCompose(feature, slot, remaining, config);
  generateFeatureEnv(feature, slot, remaining, config);
  generateSupergraphConfig(feature, slot, remaining, config);

  // Restarting is what removes the departing service's container; with nothing
  // left to run there is no container to keep, so the whole project goes down.
  let containersStopped = false;
  const by = `removing the service ${service}`;
  await recordTakedown(feature, by, remaining.length ? service : undefined);
  if (remaining.length) {
    info("Restarting containers...");
    composeUp(feature);
  } else {
    info("No local services remaining -- containers will be stopped");
    containersStopped = true;
    if (!composeDown(feature)) {
      warn(`Containers for '${feature}' may still exist -- see the docker compose output above`);
    }
  }

  info("Updating reverse proxy...");
  let proxyReloaded = false;
  if ((await routesWritten(() => generateCaddyfile(null, config))) && (await isCaddyRunning())) {
    await reloadCaddy();
    proxyReloaded = true;
  }

  return {
    feature,
    removed: service,
    remaining: [...remaining].sort(),
    containersStopped,
    proxyReloaded,
  };
}

/**
 * What {@link reloadProxy} wrote into the regenerated Caddyfile, and whether
 * Caddy accepted it.
 *
 * @example
 * ```ts
 * import { reloadProxy, type ProxyReloadResult } from "werkmeister-core/sdk";
 *
 * const r: ProxyReloadResult = await reloadProxy();
 * for (const f of r.features)
 *   console.log(`${f.feature} (slot ${f.slot}): ${f.services.join(", ") || "all k8s"}`);
 * if (!r.ok) console.error("Caddy rejected the new config");
 * ```
 */
export interface ProxyReloadResult {
  /** The features written into the Caddyfile, sorted by name. */
  features: {
    /** Feature name. */
    feature: string;
    /** The slot number its ports are offset by. */
    slot: number;
    /** Services it runs locally; empty when everything routes to k8s. */
    services: string[];
  }[];
  /** True when Caddy was down and `start` was set, so it was started rather than reloaded. */
  started: boolean;
  /** False when Caddy rejected the config or failed to start, or Docker gave no answer, so nothing was written. */
  ok: boolean;
}

// Same shape and reason as `telepresence.ts`'s `Runner`: a trailing parameter
// defaulted to the real thing. It is deliberately the *whole* boundary rather
// than a caddy runner alone: `getAllSlots` reads Docker container labels, so
// faking the proxy half and not the slot half would still need a real daemon.
/**
 * The side effects {@link reloadProxy} performs: writing the Caddyfile, reading
 * which features are up, and checking, reloading or starting Caddy. Leave it
 * out to use the real ones; pass your own to run `reloadProxy` without Docker
 * or a live Caddy, for example in a test.
 *
 * @example
 * ```ts
 * import { type ProxyOps, reloadProxy } from "werkmeister-core/sdk";
 *
 * const ops: ProxyOps = {
 *   generate: async () => undefined,
 *   slots: async () => ({ "my-feature": { slot: 1, services: ["api"] } }),
 *   running: async () => true,
 *   reload: async () => true,
 *   start: () => true,
 *   hosts: () => [],
 * };
 * console.log(await reloadProxy({}, ops));
 * ```
 */
export interface ProxyOps {
  /** Writes the Caddyfile; its result is ignored. */
  generate: () => Promise<unknown>;
  /** Every feature holding a slot, keyed by feature name. */
  slots: () => Promise<
    Record<
      string,
      {
        /** The slot number its ports are offset by. */
        slot: number;
        /** Services it runs locally. */
        services: string[];
      }
    >
  >;
  /** Whether the Caddy container is up. */
  running: () => Promise<boolean>;
  /** Hands Caddy the new Caddyfile, even an unchanged one with `force`; false when Caddy rejected it. */
  reload: (opts: { force: boolean }) => Promise<boolean>;
  /** Starts Caddy when it is down; false when it failed to start. */
  start: () => boolean;
  /** Every host the Caddyfile just written routes. */
  hosts: () => string[];
  /** Resolves a host name, to warn about hosts that don't resolve. Omitted: the system resolver. */
  lookup?: HostLookup;
}

// Wrapped rather than referenced: a bare `slots: getAllSlots` reads the imported
// binding when this module is evaluated, which throws under a partial `vi.mock`
// of `werkmeister-core/slots` that does not name `getAllSlots` — two CLI tests do
// exactly that, and would fail to load. The arrows resolve at call time.
const REAL_PROXY_OPS: ProxyOps = {
  generate: () => generateCaddyfile(),
  slots: () => getAllSlots(),
  running: () => isCaddyRunning(),
  reload: (opts) => reloadCaddy(opts),
  start: () => startCaddy(),
  hosts: () => ingressHostnames(),
};

/** *service* and everything compose starts with it: the whole depends_on chain (withLocalDeps), not only the direct deps. */
function startChain(workspace: string, service: string): string[] {
  // A visited set ends a cycle (SW-1315).
  const starts = new Set<string>();
  const walk = (s: string): void => {
    if (starts.has(s)) return;
    starts.add(s);
    for (const dep of serviceStarts(workspace, s).slice(1)) walk(dep);
  };
  walk(service);
  return [...starts];
}

/**
 * The routed hostnames of *service* and what compose starts with it, from the workspace's
 * registry: what a one-service start checks in /etc/hosts, not every route (SW-1302).
 *
 * @param workspace - The workspace folder, holding the compose.yml the start used.
 * @param service - The service started.
 * @returns The hostnames, sorted; empty when none of them is routed.
 */
export function serviceHosts(workspace: string, service: string): string[] {
  const starts = startChain(workspace, service);
  const services = workspaceServices(loadServices(), workspace);
  return ingressHostnames(
    Object.fromEntries(Object.entries(services).filter(([name]) => starts.includes(name))),
  );
}

/**
 * True, with a warning, in a branch build under internal branch-cli: the Caddyfile routes every
 * workspace, so unreviewed code must not write it (SW-555, SW-1654).
 */
function proxyLeftToInstalledCli(): boolean {
  if (process.env.WERKMEISTER_BRANCH_CLI !== "1") return false;
  warn(
    "Routing not refreshed under branch-cli: run `werkmeister infra proxy-reload` (installed CLI)",
  );
  return true;
}

// Separate from `down` so a multi-feature teardown pays for one reload rather
// than one per feature. `start` selects the whole `werkmeister infra
// proxy-reload` spelling (its progress wording and feature list), not just the
// start-if-down fallback; teardown's callers print neither, and defaulting it to
// false stops a teardown starting a proxy nobody asked for.
/**
 * Regenerates the Caddy proxy config from the features that are up and hands
 * it to Caddy, so every workspace URL points at the right containers. Call it
 * after tearing down features. Runs in-process and talks to Docker directly.
 *
 * @param options - `start`: when Caddy is not running, start it (and list the
 *   features written) instead of skipping the reload. Defaults to false.
 *   `hosts`: the hostnames to check resolve to 127.0.0.1, e.g. `serviceHosts(workspace, service)`
 *   after starting one service. Defaults to every host the Caddyfile routes.
 * @param ops - The side effects to use. Leave it out for the real Caddyfile,
 *   Docker and Caddy; see {@link ProxyOps}.
 * @returns The features written and whether Caddy took the config; see
 *   {@link ProxyReloadResult}. A rejected config, or no answer from Docker, gives
 *   `ok: false` rather than throwing.
 *
 * @example
 * ```ts
 * import { reloadProxy } from "werkmeister-core/sdk";
 *
 * const { ok, started } = await reloadProxy({ start: true });
 * if (!ok) console.error("Caddy did not accept the new config");
 * else if (started) console.log("Caddy was down, so it was started");
 * ```
 */
export async function reloadProxy(
  { start = false, hosts }: { start?: boolean; hosts?: string[] } = {},
  ops: ProxyOps = REAL_PROXY_OPS,
): Promise<ProxyReloadResult> {
  if (proxyLeftToInstalledCli()) return { features: [], started: false, ok: true };
  info(start ? "Regenerating Caddyfile..." : "Updating reverse proxy configuration...");
  if (!(await routesWritten(ops.generate))) return { features: [], started: false, ok: false };
  await warnUnresolvedHosts(hosts ?? ops.hosts(), ops.lookup);

  const allFeatures = await ops.slots();
  const features = Object.keys(allFeatures)
    .sort()
    .map((feature) => ({
      feature,
      slot: allFeatures[feature].slot,
      services: allFeatures[feature].services,
    }));

  // Emitted here rather than returned-and-rendered because the block sits
  // between the generate and the reload, so it cannot move to the command's
  // summary block — the same reason `up`'s "Local services" line uses `raw`.
  if (start) {
    if (!features.length) {
      info("No active features in Caddyfile");
    } else {
      raw(`\n  ${Colors.CYAN}Features in Caddyfile:${Colors.RESET}\n`);
      for (const { feature, slot, services } of features) {
        const svcStr = services.length ? services.join(", ") : "(no local services)";
        raw(`    ${Colors.GREEN}*${Colors.RESET} ${feature} (slot ${slot}): ${svcStr}\n`);
      }
      raw("\n");
    }
  }

  let started = false;
  let ok = true;
  if (await ops.running()) {
    if (start) {
      info("Reloading Caddy...");
    }
    ok = await ops.reload({ force: start });
  } else if (start) {
    warn("Caddy is not running -- starting it...");
    ok = ops.start();
    started = true;
  } else {
    info("Caddy is not running -- skipping reload");
  }

  return { features, started, ok };
}

/**
 * Refresh the routes after a start failed in compose with *e*, as a successful one does: its containers
 * exist, so one started by hand is then reachable (SW-1675). Any other error started nothing and is
 * ignored. Never throws, so the caller can rethrow *e*. *service* is the one a `--service` start named.
 */
export async function routeFailedStart(
  e: unknown,
  workspace: string,
  service?: string,
): Promise<void> {
  if (!(e instanceof SandboxError) || e.code !== "COMPOSE_UP_FAILED") return;
  let why = "";
  try {
    const config = { services: workspaceServices(loadServices(), workspace), ports: loadPorts() };
    const local = readServicesFromWorkspace(workspace);
    const hosts = service
      ? serviceHosts(workspace, service)
      : ingressHostnames(
          Object.fromEntries(
            Object.entries(config.services).filter(([name]) => local.includes(name)),
          ),
        );
    let caddyRuns = true;
    const { ok } = await reloadProxy(
      { hosts },
      {
        ...REAL_PROXY_OPS,
        // A whole `up` routes from the workspace's own registry, a `--service` start from the machine's.
        generate: () => generateCaddyfile(null, service ? null : config),
        running: async () => {
          caddyRuns = await isCaddyRunning();
          return caddyRuns;
        },
      },
    );
    if (ok && (caddyRuns || !hosts.length)) return;
    if (!caddyRuns) why = " (Caddy is not running)";
  } catch (err) {
    why = ` (${(err as Error).message})`;
  }
  warn(
    `Routes not live${why}: after starting a container by hand, run \`werkmeister infra proxy-reload\``,
  );
}

/**
 * Volume base names declared by the service registry, longest first.
 *
 * Longest-first matters for {@link featureFromVolume}: a per-feature volume is
 * named `<feature>-<base>` with no prefix to anchor on, so when one base name
 * ends with another ("cache" and "turbo-cache") the shorter one would otherwise
 * match first and leave part of the base in the extracted feature name.
 *
 * A registry that cannot be read yields `[]`, which classifies nothing as a
 * workspace volume — volume cleanup is skipped rather than guessing at names.
 */
export function volumeBaseNames(): string[] {
  let bases: string[];
  try {
    bases = getVolumeBaseNames();
  } catch (e) {
    warn(
      `Could not read the service registry (${e instanceof Error ? e.message : String(e)}) -- ` +
        "skipping Docker volume cleanup",
    );
    return [];
  }
  return bases.sort((a, b) => b.length - a.length || a.localeCompare(b));
}

/**
 * Every Docker volume name that looks like a workspace per-feature volume.
 *
 * They follow `<feature>-<volume_base_name>`, identified by checking against the
 * base names the service registry declares, and were created by that feature's
 * compose project ({@link isFeatureVolume}).
 */
async function listSandboxVolumes(baseNames: string[]): Promise<string[]> {
  if (!baseNames.length) {
    return [];
  }

  const allVolumes = await listVolumes();
  if (allVolumes === null) {
    return [];
  }

  const sandboxVolumes: string[] = [];
  for (const { name: vol, project } of allVolumes) {
    if (!isFeatureVolume(vol, project)) continue;
    for (const base of baseNames) {
      if (vol.endsWith(`-${base}`)) {
        sandboxVolumes.push(vol);
        break;
      }
    }
  }
  return sandboxVolumes.sort();
}

/**
 * Whether volume *name* was made by the compose project of the feature it is prefixed with.
 *
 * SW-1234: the name alone could be any project's (`myapp-pgdata` ends in a sidecar's `-pgdata`), and
 * `clean` deletes what it lists. Compose labels each volume it creates with its project,
 * `werkmeister-<feature>`, or the pre-SW-93 {@link legacyProjectName}.
 */
export function isFeatureVolume(name: string, project: string | undefined): boolean {
  if (!project) return false;
  return [projectName(""), legacyProjectName("")].some(
    (prefix) => project.startsWith(prefix) && name.startsWith(`${project.slice(prefix.length)}-`),
  );
}

/**
 * The feature name prefix of a per-feature volume, or null if it is not one.
 *
 * *baseNames* must be longest-first — see {@link volumeBaseNames}.
 */
export function featureFromVolume(volName: string, baseNames: string[]): string | null {
  for (const base of baseNames) {
    const suffix = `-${base}`;
    if (volName.endsWith(suffix)) {
      return volName.slice(0, volName.length - suffix.length);
    }
  }
  return null;
}

/**
 * What a cleanup sweep found, before it removed anything: the features that
 * are up, their per-feature Docker volumes, volumes left behind by features
 * that are gone, and slot entries with nothing behind them.
 * {@link planClean} returns it.
 *
 * @example
 * ```ts
 * import { type CleanPlan, planClean } from "werkmeister-core/sdk";
 *
 * const plan: CleanPlan = await planClean();
 * console.log(
 *   `${plan.orphanedVolumes.length} orphaned volume(s), ${plan.staleSlots.length} stale slot(s)`,
 * );
 * ```
 */
export interface CleanPlan {
  /** Features holding a slot when the sweep started, sorted. */
  activeFeatures: string[];
  /** Per-feature volumes kept because their feature is still up, sorted. */
  activeVolumes: string[];
  /** Per-feature volumes whose feature is gone, sorted. */
  orphanedVolumes: string[];
  /** Features holding a slot with neither a running container nor a compose file. */
  staleSlots: string[];
}

/**
 * What a cleanup sweep found (the {@link CleanPlan} fields) and what it then
 * actually removed. {@link runClean} returns it.
 *
 * @example
 * ```ts
 * import { type CleanResult, runClean } from "werkmeister-core/sdk";
 *
 * const r: CleanResult = await runClean();
 * const failed = r.orphanedVolumes.filter((v) => !r.removedVolumes.includes(v));
 * if (failed.length) console.warn(`Could not remove (in use?): ${failed.join(", ")}`);
 * ```
 */
export interface CleanResult extends CleanPlan {
  /** Orphaned volumes actually deleted; empty on a dry run, and short of `orphanedVolumes` when a removal failed. */
  removedVolumes: string[];
  /** Stale slots actually released; empty on a dry run. */
  releasedSlots: string[];
}

/**
 * Split *volumes* into the ones whose feature still holds a slot and the ones
 * whose feature is gone — the single decision that separates "kept" from
 * "deleted" in a sweep.
 *
 * Pulled out of {@link runClean} because it is the only part of that traversal
 * worth asserting and the only part that can be asserted without a Docker
 * daemon: everything around it is reads and progress output. A volume whose
 * name matches no base name has no feature, so it is not ours and is never
 * classified active.
 */
export function classifyVolumes(
  volumes: string[],
  baseNames: string[],
  live: Set<string>,
): { activeVolumes: string[]; orphanedVolumes: string[] } {
  const activeVolumes: string[] = [];
  const orphanedVolumes: string[] = [];
  for (const vol of volumes) {
    // SW-110: `fix-shop-node-modules` is live feature `fix-shop` under `node-modules`, or `fix` under
    // `shop-node-modules`. Any reading that leaves a live feature keeps it: a wrong one deletes node_modules.
    const isLive = baseNames.some(
      (b) => vol.endsWith(`-${b}`) && live.has(vol.slice(0, -b.length - 1)),
    );
    (isLive ? activeVolumes : orphanedVolumes).push(vol);
  }
  return { activeVolumes, orphanedVolumes };
}

// A dry run *is* the plan: the two share one traversal because the ordering of
// the progress they report is the CLI's output contract.
/**
 * Reports what {@link runClean} would remove, without removing anything: it is
 * `runClean` with `dryRun` set. Runs in-process and reads Docker directly.
 *
 * @param opts - `all`: plan as if every running feature were torn down first,
 *   so all per-feature volumes count as orphaned. Defaults to false.
 * @returns What the sweep found; see {@link CleanPlan}. Its progress is also
 *   printed as it goes.
 *
 * @example
 * ```ts
 * import { planClean, runClean } from "werkmeister-core/sdk";
 *
 * const plan = await planClean();
 * if (plan.orphanedVolumes.length || plan.staleSlots.length) await runClean();
 * ```
 */
export async function planClean(opts: { all?: boolean } = {}): Promise<CleanPlan> {
  return runClean({ ...opts, dryRun: true });
}

// The layout this emits (the volume lists, the `[dry-run] Would …` lines)
// would normally be the CLI's, but it interleaves with the work itself: the
// stale-slot scan runs `docker compose ps` *after* the volumes are removed.
// Returning it all to render at the end would reorder the output, so it goes
// out through `raw` as it happens.
/**
 * Cleans up after features that are gone: removes their leftover per-feature
 * Docker volumes and releases slot entries that have neither a running
 * container nor a workspace behind them. Volumes of features that are still
 * up are kept. Runs in-process and talks to Docker directly, printing its
 * progress as it goes.
 *
 * @param options - `all`: first tear down every running feature (volumes
 *   included) and re-point the proxy, so every per-feature volume is removed.
 *   `dryRun`: report only, remove nothing (same as {@link planClean}). Both
 *   default to false.
 * @returns What it found and what it removed; see {@link CleanResult}. A
 *   volume that could not be removed (usually still in use) is left out of
 *   `removedVolumes` rather than throwing.
 *
 * @example
 * ```ts
 * import { runClean } from "werkmeister-core/sdk";
 *
 * const { removedVolumes, releasedSlots } = await runClean();
 * console.log(`Removed ${removedVolumes.length} volume(s), released ${releasedSlots.length} slot(s)`);
 * ```
 */
export async function runClean({
  all = false,
  dryRun = false,
}: {
  all?: boolean;
  dryRun?: boolean;
} = {}): Promise<CleanResult> {
  if (dryRun) {
    info("Dry run -- nothing will be removed\n");
  }

  const activeFeatures = Object.keys(await getAllSlots()).sort();
  // Emptied by an `--all` teardown: everything it stopped is orphaned after it.
  let live = new Set(activeFeatures);

  if (live.size) {
    raw(`  ${Colors.CYAN}Active features:${Colors.RESET} ${activeFeatures.join(", ")}\n`);
  } else {
    raw(`  ${Colors.DIM}No active features${Colors.RESET}\n`);
  }
  raw("\n");

  if (all && live.size) {
    info("--all: tearing down active features...");
    for (const feature of activeFeatures) {
      if (dryRun) {
        raw(`  ${Colors.DIM}[dry-run] Would stop: ${feature}${Colors.RESET}\n`);
        continue;
      }
      info(`Stopping ${feature}...`);
      await recordTakedown(feature, "a `machine clean --all`");
      if (!composeDown(feature, { removeVolumes: true })) {
        warn(`Containers for '${feature}' may still exist -- see the docker compose output above`);
      }
      await releaseSlot(feature);
    }
    if (!dryRun) {
      if ((await routesWritten(() => generateCaddyfile())) && (await isCaddyRunning())) {
        await reloadCaddy();
      }
    }
    raw("\n");
    live = new Set();
  }

  info("Scanning for per-feature Docker volumes...");
  const baseNames = volumeBaseNames();
  const sandboxVolumes = await listSandboxVolumes(baseNames);

  const removedVolumes: string[] = [];
  const { activeVolumes, orphanedVolumes } = classifyVolumes(sandboxVolumes, baseNames, live);

  if (!sandboxVolumes.length) {
    raw(`  ${Colors.DIM}No per-feature Docker volumes found${Colors.RESET}\n`);
  } else {
    if (activeVolumes.length) {
      raw(`\n  ${Colors.CYAN}Active feature volumes (kept):${Colors.RESET}\n`);
      for (const vol of activeVolumes) {
        raw(`    ${Colors.DIM}${vol}${Colors.RESET}\n`);
      }
    }

    if (orphanedVolumes.length) {
      raw(`\n  ${Colors.YELLOW}Orphaned volumes to remove:${Colors.RESET}\n`);
      for (const vol of orphanedVolumes) {
        if (dryRun) {
          raw(`    ${Colors.DIM}[dry-run] Would remove: ${vol}${Colors.RESET}\n`);
        } else if (await removeVolume(vol)) {
          raw(`    ${Colors.GREEN}Removed:${Colors.RESET} ${vol}\n`);
          removedVolumes.push(vol);
        } else {
          raw(`    ${Colors.RED}Failed:${Colors.RESET} ${vol} (may be in use)\n`);
        }
      }
      if (!dryRun) {
        success(`Removed ${removedVolumes.length}/${orphanedVolumes.length} orphaned volume(s)`);
      }
    } else {
      raw(`\n  ${Colors.DIM}No orphaned volumes found${Colors.RESET}\n`);
    }
  }

  // Re-read: an `--all` teardown has already released these.
  const remaining = Object.keys(await getAllSlots());
  const staleSlots: string[] = [];
  const releasedSlots: string[] = [];
  if (!all) {
    for (const feature of remaining) {
      const running = (await getContainerStatus(feature)).filter((c) => c.status === "running");
      if (!running.length && workspaceForFeature(feature) === null) {
        staleSlots.push(feature);
      }
    }

    if (staleSlots.length) {
      raw(
        `\n  ${Colors.YELLOW}Stale slot entries ` +
          `(no running containers or compose file):${Colors.RESET}\n`,
      );
      for (const feature of staleSlots) {
        if (dryRun) {
          raw(`    ${Colors.DIM}[dry-run] Would release slot: ${feature}${Colors.RESET}\n`);
        } else {
          await releaseSlot(feature);
          releasedSlots.push(feature);
          raw(`    ${Colors.GREEN}Released:${Colors.RESET} ${feature}\n`);
        }
      }
    }
  }

  // `docker run --rm` removes only a container that ran: the probe's 4 s cap can kill it in between (SW-969).
  const probes = sweepVmLoadProbes(dryRun);
  if (probes.length)
    raw(
      `\n  ${dryRun ? `${Colors.DIM}[dry-run] Would remove` : `${Colors.GREEN}Removed`} ` +
        `${probes.length} leftover load-probe container(s)${Colors.RESET}\n`,
    );

  return {
    activeFeatures,
    activeVolumes,
    orphanedVolumes,
    staleSlots,
    removedVolumes,
    releasedSlots,
  };
}

/**
 * A feature with no slot was never brought up (or has been torn down), so there
 * is nothing to act on. Shared because both callers must raise the *same* code
 * — the CLI matches on it to print its "start it with" hint.
 */
async function requireSlot(feature: string): Promise<number> {
  const slot = await getSlot(feature);
  if (slot === null) {
    throw new SandboxError(
      `Feature '${feature}' is not running (no slot allocated)`,
      "NOT_RUNNING",
    );
  }
  return slot;
}

export interface TeardownNotes {
  workspace: string | null;
  handoff: Note | null;
  decisions: Note[];
  /** Graduations whose scaffold has since been committed, closed out by this read. */
  graduated: Note[];
}

/**
 * The workspace notes a teardown wants to show, read before anything is removed.
 *
 * Ordering is the contract, not a detail: `workspaceForFeature` resolves through
 * compose labels on the feature's *still-running* containers, so this must be
 * called before `down`. Reconciling graduations here is what stops a decision
 * whose scaffold already landed from being offered again.
 *
 * Reading is all this does. Deciding whether to prompt about what comes back is
 * a TTY question, and stays with the caller.
 */
export async function teardownNotes(feature: string): Promise<TeardownNotes> {
  const workspace = workspaceForFeature(feature);
  if (workspace === null) {
    return { workspace: null, handoff: null, decisions: [], graduated: [] };
  }
  const { decisions } = strategyFor(workspace);
  const graduated = reconcileGraduating(workspace, null, decisions);
  return {
    workspace,
    handoff: latestHandoff(workspace),
    decisions: decisions.open(workspace),
    graduated,
  };
}
