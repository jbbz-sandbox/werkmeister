/**
 * SW-1603: containers went down mid-gate and nothing said what took them. Every verb that removes a
 * feature's containers names itself in the workspace's stop record first. Docker is faked; the record is real.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("werkmeister-core/scheduler_client", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/scheduler_client")>()),
  // Handed to the daemon, so no real queue or daemon is reached.
  schedulerOp: async () => 0,
}));
vi.mock("werkmeister-core/compose", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/compose")>()),
  composeDown: vi.fn(() => true),
  composeDownAsync: vi.fn(async () => true),
  composeUp: vi.fn(() => true),
  getContainerStatus: vi.fn(),
  workspaceForFeature: vi.fn(),
}));
vi.mock("werkmeister-core/slots", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/slots")>()),
  getSlot: vi.fn(async () => 1),
  requireLeasedSlot: vi.fn(async () => 1),
  getAllSlots: vi.fn(),
  releaseSlot: vi.fn(),
}));
vi.mock("werkmeister-core/config", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/config")>()),
  loadServices: () => ({}),
  loadPorts: () => ({}),
  getVolumeBaseNames: () => [],
}));
vi.mock("werkmeister-core/generate", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/generate")>()),
  generateCaddyfile: vi.fn(),
  generateFeatureCompose: vi.fn(),
  generateFeatureEnv: vi.fn(),
  generateSupergraphConfig: vi.fn(),
}));
vi.mock("werkmeister-core/caddy", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/caddy")>()),
  isCaddyRunning: async () => false,
}));
vi.mock("werkmeister-core/docker", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/docker")>()),
  listVolumes: async () => [],
}));
vi.mock("werkmeister-core/telepresence", () => ({
  leaveFeatureIntercepts: () => [],
  releaseIdleTelepresence: async () => ({ uninstalled: [], quit: false }),
}));

import { readLastStop } from "werkmeister-core/agent_state";
import {
  type ContainerStatus,
  composeDown,
  composeDownAsync,
  composeUp,
  getContainerStatus,
  workspaceForFeature,
} from "werkmeister-core/compose";
import { down, removeService, runClean } from "werkmeister-core/lifecycle";
import { withReporter } from "werkmeister-core/reporter";
import { getAllSlots } from "werkmeister-core/slots";
import { makeRecorder } from "../../commands/__tests__/helpers/recorder.js";

let home: string;
let ws: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "takedown-record-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("WERKMEISTER_CONFIG_FILE", path.join(home, "config.yaml"));
  ws = path.join(home, "demo");
  fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
  vi.mocked(workspaceForFeature).mockReturnValue(ws);
  vi.mocked(getContainerStatus).mockResolvedValue([
    { name: "demo-api", service: "api", status: "running" } as ContainerStatus,
    { name: "demo-web", service: "web", status: "running" } as ContainerStatus,
  ]);
  slotWith("api", "web");
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

const slotWith = (...services: string[]) =>
  vi
    .mocked(getAllSlots)
    .mockResolvedValue({ demo: { services } } as unknown as Awaited<
      ReturnType<typeof getAllSlots>
    >);

/** Run *verb*; the record as the fake docker call *takes* the containers down, so a killed gate row finds it. */
async function recordWhen(
  takes: typeof composeDown | typeof composeDownAsync | typeof composeUp,
  verb: () => Promise<unknown>,
) {
  let seen: ReturnType<typeof readLastStop> = null;
  vi.mocked(takes as () => unknown).mockImplementationOnce(() => {
    seen = readLastStop(ws);
    return true;
  });
  await withReporter(makeRecorder().reporter, verb);
  expect(fs.existsSync(path.join(home, "demo", ".werkmeister", "last-stop.json"))).toBe(true);
  return seen;
}

it("`feature down` is recorded before the containers go", async () => {
  expect(await recordWhen(composeDownAsync, () => down("demo"))).toMatchObject({
    why: "a `feature down`",
    asked: true,
  });
});

it("`machine clean --all` is recorded in each workspace it takes down", async () => {
  expect(await recordWhen(composeDown, () => runClean({ all: true }))).toMatchObject({
    why: "a `machine clean --all`",
    asked: true,
  });
});

it("removing one service records that container only: the others stay up", async () => {
  expect(await recordWhen(composeUp, () => removeService("demo", "web"))).toMatchObject({
    why: "removing the service web",
    asked: true,
    containers: ["demo-web"],
  });
});

it("removing the last service records the whole feature", async () => {
  slotWith("api");
  const last = await recordWhen(composeDown, () => removeService("demo", "api"));
  expect(last).toMatchObject({ why: "removing the service api", asked: true });
  expect(last).not.toHaveProperty("containers");
});
