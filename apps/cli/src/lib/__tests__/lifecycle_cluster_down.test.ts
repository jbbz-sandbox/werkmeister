/**
 * SW-1648: with Kubernetes off, `feature up --service frontend` blamed `frontend` and never named the
 * cluster, while its dependency `backend` crash-looped on the dead port-forward. Docker, compose and
 * kubectl are faked; the start, the cluster check and the message are real.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  services: {} as Record<string, Record<string, unknown>>,
  clusterUp: false,
  forwarderUp: false,
  kubectl: [] as string[],
}));

vi.mock("werkmeister-core/scheduler_client", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/scheduler_client")>()),
  schedulerOp: async (_op: string, _args: unknown, local: () => Promise<unknown>) => local(),
}));
vi.mock("werkmeister-core/proc", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/proc")>()),
  run: vi.fn((cmd: string[]) => {
    const readyz = cmd[0] === "kubectl" && cmd.includes("/readyz");
    if (readyz) fake.kubectl.push(cmd.join(" "));
    return { status: readyz && !fake.clusterUp ? 1 : 0, stdout: "", stderr: "" };
  }),
}));
vi.mock("werkmeister-core/docker", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/docker")>()),
  projectContainers: async (_project: string, service?: string) =>
    service === "k8s-forwards" && fake.forwarderUp ? [{ state: "running", health: "healthy" }] : [],
}));
vi.mock("werkmeister-core/compose", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/compose")>()),
  composeUpAsync: vi.fn(async () => false),
  composeUpServiceAsync: vi.fn(async () => false),
  getContainerStatus: vi.fn(async () => []),
}));
vi.mock("werkmeister-core/caddy", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/caddy")>()),
  ensureSharedNetwork: () => true,
}));
vi.mock("werkmeister-core/config", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/config")>()),
  loadPorts: () => ({ slots: { start: 11000, size: 20 } }),
  loadServices: () => fake.services,
}));
vi.mock("werkmeister-core/generate", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/generate")>()),
  generateSupergraphConfig: () => null,
  isFeatureComposeStale: () => false,
  writeServiceSecretEnvs: () => {},
}));
vi.mock("werkmeister-core/slots", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/slots")>()),
  requireLeasedSlot: async () => 2,
  getPortRange: () => [11020, 11039],
}));

import { getContainerStatus } from "werkmeister-core/compose";
import { startService, up } from "werkmeister-core/lifecycle";
import { type Reporter, withReporter } from "werkmeister-core/reporter";
import { writeLeases } from "werkmeister-core/scheduler_state";

const quiet: Reporter = { passthrough: false, emit: () => {} };
const box = (service: string, status: string, health = "") => ({
  name: `mine-${service}`,
  status,
  health,
  ports: "",
  service,
  role: "",
  exitCode: 0,
});
/** What compose leaves when `frontend` waits on a `backend` that never turns healthy. */
const backendDown = [box("backend", "running", "unhealthy"), box("frontend", "created")];
let tmp: string;
let mine: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cluster-down-"));
  fs.writeFileSync(path.join(tmp, "config.yaml"), "budget:\n  memory: 8G\n  cpus: 6\n");
  vi.stubEnv("HOME", path.join(tmp, "home"));
  vi.stubEnv("WERKMEISTER_CONFIG_FILE", path.join(tmp, "config.yaml"));
  vi.stubEnv("WERKMEISTER_TEMP_HOME", "");
  mine = path.join(tmp, "mine");
  fs.mkdirSync(path.join(mine, ".werkmeister"), { recursive: true });
  fs.writeFileSync(path.join(mine, ".werkmeister", "workspace.yml"), "autonomous: true\n");
  fs.writeFileSync(path.join(mine, ".env"), "WERKMEISTER_SLOT=2\nSERVICES=backend,frontend\n");
  fs.writeFileSync(
    path.join(mine, "compose.yml"),
    "services:\n  backend: {}\n  frontend:\n    depends_on:\n      backend: { condition: service_healthy }\n",
  );
  writeLeases({ mine: { slot: 2, workspace: mine } });
  fake.services = {
    backend: {
      type: "api",
      k8s_forward_port: 9052,
      environment: { DB_HOST: "k8s-postgres" },
    },
    frontend: { type: "web", depends_on: ["backend"] },
  };
  fake.clusterUp = false;
  fake.forwarderUp = false;
  fake.kubectl.length = 0;
  vi.mocked(getContainerStatus).mockResolvedValue(backendDown);
});
afterEach(() => {
  vi.mocked(getContainerStatus).mockReset().mockResolvedValue([]);
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const failure = async (start: () => Promise<unknown>): Promise<string> => {
  const e = await withReporter(quiet, start).then(
    () => expect.fail("the start succeeded"),
    (err) => err,
  );
  expect(e.code).toBe("COMPOSE_UP_FAILED");
  return e.message;
};

describe.each([
  ["feature up --service frontend", () => startService("mine", mine, "frontend")],
  ["feature up", () => up("mine", mine)],
])("%s that fails", (_name, start) => {
  it("ends on the unreachable cluster and its fix, and points at the failed container's log", async () => {
    const message = await failure(start);
    expect(message).toContain("`werkmeister feature logs mine backend`");
    expect(message).not.toContain("feature logs mine frontend");
    const last = message.trimEnd().split("\n").at(-1);
    expect(last).toMatch(/k8s cluster/);
    expect(last).toMatch(/Kubernetes.*w9r-k8s-forwards.*rerun/);
  });

  it("does not mention the cluster when the forwarder is healthy", async () => {
    // kubectl's current context can be another cluster, down, than the one the forwarder is pinned to.
    fake.forwarderUp = true;
    const message = await failure(start);
    expect(message).toContain("`werkmeister feature logs mine backend`");
    expect(message).not.toMatch(/cluster|kubernetes/i);
  });

  it("does not ask for the cluster when no started service needs it", async () => {
    fake.services.backend = { type: "api", k8s_forward_port: 9052 };
    expect(await failure(start)).not.toMatch(/cluster|kubernetes/i);
    expect(fake.kubectl).toEqual([]);
  });
});

it("does not mention the cluster when it answers and only the forwarder is down", async () => {
  fake.clusterUp = true;
  expect(await failure(() => startService("mine", mine, "frontend"))).not.toMatch(
    /cluster|kubernetes/i,
  );
});

it("does not ask for the cluster on a machine that forwards nothing from one", async () => {
  fake.services.backend = { type: "api", k8s_deployment: "backend" };
  expect(await failure(() => startService("mine", mine, "frontend"))).not.toMatch(
    /cluster|kubernetes/i,
  );
  expect(fake.kubectl).toEqual([]);
});

it("does not ask for the cluster when only a service it didn't start needs it", async () => {
  fake.services = {
    backend: { type: "api", k8s_forward_port: 9052, environment: { DB_HOST: "k8s-postgres" } },
    docs: { type: "web" },
  };
  vi.mocked(getContainerStatus).mockResolvedValue([box("docs", "restarting")]);
  expect(await failure(() => startService("mine", mine, "docs"))).not.toMatch(
    /cluster|kubernetes/i,
  );
  expect(fake.kubectl).toEqual([]);
});

it("does not ask for the cluster after the person stopped the start", async () => {
  await failure(() => up("mine", mine, { signal: AbortSignal.abort() }));
  // Once, by the forwards check before the start.
  expect(fake.kubectl).toHaveLength(1);
});

it("names the dependency, crash-looping and back at `starting`, not the service waiting on it", async () => {
  vi.mocked(getContainerStatus).mockResolvedValue([
    box("frontend", "running", "unhealthy"),
    box("backend", "running", "starting"),
  ]);
  expect(await failure(() => startService("mine", mine, "frontend"))).toContain(
    "backend is starting, `werkmeister feature logs mine backend` shows why",
  );
});

it("names the unhealthy service, not one listed first that is only slow to start", async () => {
  vi.mocked(getContainerStatus).mockResolvedValue([
    box("api", "running", "starting"),
    box("backend", "running", "unhealthy"),
  ]);
  fs.writeFileSync(path.join(mine, ".env"), "WERKMEISTER_SLOT=2\nSERVICES=api,backend\n");
  fs.writeFileSync(path.join(mine, "compose.yml"), "services:\n  api: {}\n  backend: {}\n");
  fake.services.api = { type: "api" };
  expect(await failure(() => up("mine", mine))).toContain("backend is unhealthy, ");
});

it("does not name a slow service when a setup container is what failed", async () => {
  vi.mocked(getContainerStatus).mockResolvedValue([
    box("backend", "running", "starting"),
    { ...box("install-setup", "exited"), exitCode: 4 },
  ]);
  const message = await failure(() => up("mine", mine));
  expect(message).not.toMatch(/backend/);
  expect(message).toMatch(/mine-install-setup exited 4/);
});

it("does not name a service an earlier stop left exited behind a failed setup container", async () => {
  fs.writeFileSync(
    path.join(mine, "compose.yml"),
    "services:\n  install-setup: {}\n  backend:\n    depends_on: [install-setup]\n  frontend:\n    depends_on: [backend]\n",
  );
  // Direct, and with a `backend` never started in between.
  for (const left of [{ ...box("backend", "exited"), exitCode: 137 }, box("backend", "created")]) {
    vi.mocked(getContainerStatus).mockResolvedValue([
      left,
      { ...box("frontend", "exited"), exitCode: 137 },
      { ...box("install-setup", "exited"), exitCode: 4 },
    ]);
    const message = await failure(() => up("mine", mine));
    expect(message).not.toMatch(/backend|frontend/);
    expect(message).toMatch(/mine-install-setup exited 4/);
  }
});

it("names a dependency of a dependency", async () => {
  fake.services.db = { type: "api" };
  fs.writeFileSync(
    path.join(mine, "compose.yml"),
    "services:\n  db: {}\n  backend:\n    depends_on: [db]\n  frontend:\n    depends_on: [backend]\n",
  );
  vi.mocked(getContainerStatus).mockResolvedValue([
    box("backend", "running", "unhealthy"),
    box("db", "running", "unhealthy"),
    box("frontend", "created"),
  ]);
  expect(await failure(() => startService("mine", mine, "frontend"))).toContain(
    "db is unhealthy, `werkmeister feature logs mine db` shows why",
  );
});

it("still points at the requested service when that is the one that failed", async () => {
  vi.mocked(getContainerStatus).mockResolvedValue([
    box("backend", "running", "healthy"),
    box("frontend", "restarting"),
  ]);
  expect(await failure(() => startService("mine", mine, "frontend"))).toContain(
    "`werkmeister feature logs mine frontend`",
  );
});
