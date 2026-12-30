/**
 * SW-1675: which failed starts refresh the shared proxy's routes. Docker, compose, Caddy and the Caddyfile
 * write are faked; the start and the decision to refresh are real. `up_failed_routes.test.ts` drives the
 * same failure through the built CLI and reads the Caddyfile.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("werkmeister-core/scheduler_client", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/scheduler_client")>()),
  schedulerOp: async (_op: string, _args: unknown, local: () => Promise<unknown>) => local(),
}));
vi.mock("werkmeister-core/proc", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/proc")>()),
  run: vi.fn(() => ({ status: 0, stdout: "", stderr: "" })),
}));
vi.mock("werkmeister-core/docker", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/docker")>()),
  docker: () => ({
    getContainer: () => ({
      start: async () => {
        throw new Error("port is already allocated");
      },
    }),
  }),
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
  isCaddyRunning: vi.fn(async () => true),
  reloadCaddy: vi.fn(async () => true),
}));
vi.mock("werkmeister-core/config", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/config")>()),
  loadPorts: () => ({ slots: { start: 11000, size: 20 } }),
  loadServices: () => ({ api: { type: "api" } }),
}));
vi.mock("werkmeister-core/generate", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/generate")>()),
  generateCaddyfile: vi.fn(async () => ""),
  generateSupergraphConfig: () => null,
  isFeatureComposeStale: () => false,
  writeServiceSecretEnvs: () => {},
}));
vi.mock("werkmeister-core/slots", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/slots")>()),
  getAllSlots: async () => ({}),
  getAllSlotsFromDocker: async () => ({}),
  requireLeasedSlot: async () => 2,
  getPortRange: () => [11020, 11039],
}));

import { writeWaiting } from "werkmeister-core/agent_state";
import { isCaddyRunning, reloadCaddy } from "werkmeister-core/caddy";
import { getContainerStatus } from "werkmeister-core/compose";
import { SandboxError } from "werkmeister-core/errors";
import { generateCaddyfile } from "werkmeister-core/generate";
import { grantWaiters, routeFailedStart, startService, up } from "werkmeister-core/lifecycle";
import { collectingReporter, withReporter } from "werkmeister-core/reporter";
import { enqueue, writeLeases } from "werkmeister-core/scheduler_state";

const box = (status: string, health = "") => ({
  name: "mine-api",
  status,
  health,
  ports: "",
  service: "api",
  role: "",
  exitCode: 0,
});
let tmp: string;
let mine: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "failed-routes-"));
  fs.writeFileSync(path.join(tmp, "config.yaml"), "budget:\n  memory: 8G\n  cpus: 6\n");
  vi.stubEnv("HOME", path.join(tmp, "home"));
  vi.stubEnv("WERKMEISTER_CONFIG_FILE", path.join(tmp, "config.yaml"));
  vi.stubEnv("WERKMEISTER_BRANCH_CLI", "");
  mine = path.join(tmp, "mine");
  fs.mkdirSync(path.join(mine, ".werkmeister"), { recursive: true });
  fs.writeFileSync(path.join(mine, ".werkmeister", "workspace.yml"), "autonomous: true\n");
  fs.writeFileSync(path.join(mine, ".env"), "WERKMEISTER_SLOT=2\nSERVICES=api\n");
  fs.writeFileSync(path.join(mine, "compose.yml"), "services:\n  api: {}\n");
  writeLeases({ mine: { slot: 2, workspace: mine } });
  vi.mocked(getContainerStatus).mockResolvedValue([box("running", "unhealthy")]);
  vi.mocked(generateCaddyfile).mockClear();
  vi.mocked(reloadCaddy).mockReset().mockResolvedValue(true);
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Runs *start* and returns what it printed and the error it ended with. */
const failed = async (start: () => Promise<unknown>) => {
  const out = collectingReporter();
  const e = await withReporter(out, start).then(
    () => expect.fail("the start succeeded"),
    (err) => err,
  );
  return { e, text: out.text() };
};

it("a failed `up` refreshes the routes, without cutting other workspaces' WebSockets by force", async () => {
  const { e, text } = await failed(() => up("mine", mine));
  expect(e.message).toContain("Failed to start containers");
  expect(generateCaddyfile).toHaveBeenCalledOnce();
  expect(reloadCaddy).toHaveBeenCalledExactlyOnceWith({ force: false });
  expect(text).not.toContain("infra proxy-reload");
});

it("routes a whole `up` from the workspace's own registry, a `--service` start from the machine's", async () => {
  const repo = path.join(mine, "code", "shop");
  fs.mkdirSync(path.join(repo, ".werkmeister"), { recursive: true });
  fs.writeFileSync(path.join(repo, ".git"), "gitdir: elsewhere\n");
  fs.writeFileSync(
    path.join(repo, ".werkmeister", "services.yaml"),
    "services:\n  branch-only:\n    type: api\n",
  );
  const e = new SandboxError("no", "COMPOSE_UP_FAILED");
  await routeFailedStart(e, mine);
  await routeFailedStart(e, mine, "api");
  const [[, whole], [, single]] = vi.mocked(generateCaddyfile).mock.calls;
  expect(Object.keys(whole?.services ?? {})).toEqual(["api", "branch-only"]);
  expect(single).toBeNull();
});

it("so does one that ends telling the person to `docker start` a Created container", async () => {
  vi.mocked(getContainerStatus).mockResolvedValue([box("created")]);
  const { e } = await failed(() => up("mine", mine));
  expect(e.message).toContain("`docker start mine-api`");
  expect(reloadCaddy).toHaveBeenCalledOnce();
});

it("an `up` the person stopped leaves the proxy alone", async () => {
  const { e } = await failed(() => up("mine", mine, { signal: AbortSignal.abort() }));
  expect(e.code).toBe("COMPOSE_UP_FAILED");
  expect(generateCaddyfile).not.toHaveBeenCalled();
});

it("when Caddy refuses the config, the start's own error still ends it, and a warning names the command", async () => {
  vi.mocked(reloadCaddy).mockResolvedValue(false);
  const { e, text } = await failed(() => up("mine", mine));
  expect(e.message).toContain("Failed to start containers");
  expect(text).toContain("`werkmeister infra proxy-reload`");
});

it("with Caddy stopped and nothing of the workspace's routed, names no command", async () => {
  vi.mocked(isCaddyRunning).mockResolvedValueOnce(false);
  const { text } = await failed(() => up("mine", mine));
  expect(isCaddyRunning).toHaveBeenCalled();
  expect(text).not.toContain("infra proxy-reload");
});

it("a queued `--service` start that fails when granted refreshes them too", async () => {
  await enqueue("mine", mine);
  writeWaiting(mine, {
    position: 1,
    reason: "waiting for capacity",
    services: ["api"],
    since: "2026-11-16T00:00:00.000Z",
    parked: { service: "api" },
  });
  expect(await withReporter(collectingReporter(), grantWaiters)).toEqual([]);
  expect(reloadCaddy).toHaveBeenCalledOnce();
});

it("the PR gate's start, `startService` alone, leaves the proxy alone", async () => {
  const { e } = await failed(() => startService("mine", mine, "api"));
  expect(e.code).toBe("COMPOSE_UP_FAILED");
  expect(generateCaddyfile).not.toHaveBeenCalled();
});

it.each(["NO_CAPACITY", "HOST_LOAD", "MISSING_SECRETS"])(
  "%s started nothing, so it refreshes nothing",
  async (code) => {
    await routeFailedStart(new SandboxError("no", code), mine, "api");
    expect(generateCaddyfile).not.toHaveBeenCalled();
  },
);
