/**
 * SW-1581: the PR gate reads a test row killed with exit 137 as out of memory unless werkmeister
 * recorded a stop, so a person's `feature stop` and the session's auto-stop must each leave a record.
 * Docker is faked; `stop()` and the record file are real.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("werkmeister-core/scheduler_client", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/scheduler_client")>()),
  // A grant is reported handed to the daemon, so no real queue or daemon is reached.
  schedulerOp: async () => 0,
}));
vi.mock("werkmeister-core/compose", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/compose")>()),
  composeStop: vi.fn(async () => true),
  composeRestart: vi.fn(async () => true),
  getContainerStatus: vi.fn(async () => []),
  workspaceForFeature: vi.fn(() => null),
}));
vi.mock("werkmeister-core/slots", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/slots")>()),
  getSlot: vi.fn(async () => 1),
}));
vi.mock("werkmeister-core/docker", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/docker")>()),
  runningExecCommands: async () => ["sh -c npm test"],
}));
vi.mock("werkmeister-core/daemon_client", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/daemon_client")>()),
  callTool: vi.fn(),
}));

import { readLastStop, readNudge, writeLastStop } from "werkmeister-core/agent_state";
import {
  type ContainerStatus,
  composeRestart,
  composeStop,
  getContainerStatus,
  workspaceForFeature,
} from "werkmeister-core/compose";
import { callTool, DaemonUnavailable } from "werkmeister-core/daemon_client";
import { withReporter } from "werkmeister-core/reporter";
import { run as runRestart } from "../restart.js";
import { run as runStop } from "../stop.js";
import { makeRecorder } from "./helpers/recorder.js";

let home: string;
let ws: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "stop-record-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("WERKMEISTER_CONFIG_FILE", path.join(home, "config.yaml"));
  ws = path.join(home, "demo");
  fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
  vi.mocked(workspaceForFeature).mockReturnValue(ws);
  vi.mocked(getContainerStatus).mockResolvedValue([
    { name: "demo-api", service: "api", status: "running" } as ContainerStatus,
  ]);
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

const stopWith = (args: Record<string, unknown>) =>
  withReporter(makeRecorder().reporter, () => runStop({ feature: "demo", ...args }));

it.each([
  ["a `feature stop`", {}],
  // The daemon's `stop` tool calls the same stop(feature); here it is down, so the hook's child does.
  ["the session's auto-stop: its last session ended", { via_daemon: true }],
])("%s leaves a stop record that names it, under the temp HOME", async (why, args) => {
  vi.mocked(callTool).mockRejectedValue(new DaemonUnavailable("ECONNREFUSED"));
  const before = Date.now();
  // Written before the containers go, so a gate row they kill already finds it.
  vi.mocked(composeStop).mockImplementationOnce(async () => {
    expect(readLastStop(ws)).toMatchObject({ asked: true, why });
    return true;
  });
  await stopWith(args);
  expect(composeStop).toHaveBeenCalledWith("demo");
  // Again out here: the auto-stop's child swallows what its stop throws, a failed expect included.
  expect(readLastStop(ws)?.why).toBe(why);
  const file = path.join(ws, ".werkmeister", "last-stop.json");
  expect(file.startsWith(home + path.sep)).toBe(true);
  expect(fs.existsSync(file)).toBe(true);
  expect(Date.parse(readLastStop(ws)?.at ?? "")).toBeGreaterThanOrEqual(before);
  // Whoever asked knows it: no "your commands were killed" message to their session.
  expect(readNudge(ws)).toBeNull();
});

// Between its stop and its start a restarted container reads `exited`, as a killed one does.
it("a `feature restart` is recorded before the containers go down", async () => {
  vi.mocked(composeRestart).mockImplementationOnce(async () => {
    expect(readLastStop(ws)).toMatchObject({ asked: true, why: "a `feature restart`" });
    return true;
  });
  await withReporter(makeRecorder().reporter, () => runRestart({ feature: "demo" }));
  expect(composeRestart).toHaveBeenCalledWith("demo");
});

// A gate row can be frozen mid-run by Pause; stopping it then kills the row too.
it("a stop of paused containers is recorded", async () => {
  vi.mocked(getContainerStatus).mockResolvedValue([
    { name: "demo-api", service: "api", status: "paused" } as ContainerStatus,
  ]);
  await stopWith({});
  expect(readLastStop(ws)?.asked).toBe(true);
});

it("a stop with nothing running keeps the record of the stop that did it", async () => {
  vi.mocked(getContainerStatus).mockResolvedValue([]);
  const reaped = { at: "2026-12-01T00:00:00Z", why: "idle ≥ 30 min", killed: ["pnpm test"] };
  writeLastStop(ws, reaped);
  await stopWith({});
  expect(readLastStop(ws)).toEqual(reaped);
});
