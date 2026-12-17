/**
 * SW-1431: a capacity wait that released its own set (SW-675) and then could not bring it back names
 * the service it waited to start, says capacity is the cause and a rerun retries, and never says
 * "still stopped: none" when every released container is running again. Docker is faked; the files are real.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("werkmeister-core/scheduler_client", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/scheduler_client")>()),
  schedulerOp: async (op: string, _args: unknown, local: () => Promise<unknown>) =>
    op === "grant-later" ? 1 : local(),
}));
vi.mock("werkmeister-core/proc", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/proc")>()),
  run: vi.fn(),
}));
vi.mock("werkmeister-core/compose", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/compose")>()),
  composeStop: vi.fn(async () => true),
  composeUpServiceAsync: vi.fn(async () => true),
  getContainerStatus: vi.fn(async () => []),
  workspaceForFeature: vi.fn(() => null),
}));
vi.mock("werkmeister-core/slots", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/slots")>()),
  getSlot: vi.fn(async () => 1),
}));
vi.mock("werkmeister-core/docker", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/docker")>()),
  runningExecCommands: async () => [],
}));
vi.mock("werkmeister-core/reporter", async (orig) => ({
  ...(await orig<typeof import("werkmeister-core/reporter")>()),
  info: vi.fn(),
}));

import { composeStop, composeUpServiceAsync, getContainerStatus } from "werkmeister-core/compose";
import { admitServiceStart } from "werkmeister-core/lifecycle";
import { run } from "werkmeister-core/proc";
import { writeLeases } from "werkmeister-core/scheduler_state";

let tmp: string;

const CORE_AND_API =
  "services:\n  core:\n    deploy:\n      resources:\n        limits: { cpus: '3' }\n  api:\n    profiles: [on-demand]\n    deploy:\n      resources:\n        limits: { cpus: '1' }\n";

function workspace(name: string, compose: string): string {
  const ws = path.join(tmp, name);
  fs.mkdirSync(path.join(ws, ".werkmeister", "sessions"), { recursive: true });
  fs.writeFileSync(path.join(ws, ".werkmeister", "workspace.yml"), "autonomous: true\n");
  fs.writeFileSync(path.join(ws, "compose.yml"), compose);
  // A working session, so the other feature's lease is never preempted (SW-546).
  const at = new Date().toISOString();
  fs.writeFileSync(
    path.join(ws, ".werkmeister", "sessions", "s1.json"),
    JSON.stringify({ status: "busy", at, last: at }),
  );
  return ws;
}

/** The other feature holds *otherCpus* of the 6-CPU budget; mine's running core holds mineCpus(). */
const both = (other: string, mine: string, otherCpus: number, mineCpus: () => number) =>
  vi.mocked(run).mockImplementation((cmd: string[]) =>
    cmd[1] === "ps"
      ? { status: 0, stdout: "id1\nid2\n", stderr: "" }
      : {
          status: 0,
          stdout:
            `other\t${other}\t2026-11-06T10:00:00Z\t0\t${otherCpus * 1e9}\n` +
            (mineCpus() ? `mine\t${mine}\t2026-11-06T10:00:00Z\t0\t${mineCpus() * 1e9}\n` : ""),
          stderr: "",
        },
  );

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "capacity-restart-"));
  fs.writeFileSync(path.join(tmp, "config.yaml"), "budget:\n  memory: 8G\n  cpus: 6\n");
  vi.stubEnv("WERKMEISTER_CONFIG_FILE", path.join(tmp, "config.yaml"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.mocked(getContainerStatus).mockReset();
  vi.mocked(getContainerStatus).mockResolvedValue([]);
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Mine waits to start api, releases its running core, gets room, and compose's `up --wait` of core fails. */
async function failedRestart(coreAfter: "running" | "exited"): Promise<Error & { code?: string }> {
  const other = workspace("other", CORE_AND_API);
  const mine = workspace("mine", CORE_AND_API);
  writeLeases({ mine: { slot: 2, workspace: mine } });
  let mineCpus = 3;
  both(other, mine, 3, () => mineCpus);
  vi.mocked(getContainerStatus)
    .mockResolvedValueOnce([{ name: "mine-core", status: "running", service: "core" } as never])
    .mockResolvedValueOnce([{ name: "mine-core", status: coreAfter, service: "core" } as never]);
  vi.mocked(composeStop).mockImplementation(async (f: string) => {
    if (f === "mine") mineCpus = 0;
    return true;
  });
  vi.mocked(composeUpServiceAsync).mockResolvedValueOnce(false);
  const sleep = async () => both(other, mine, 0, () => mineCpus);
  return admitServiceStart("mine", mine, "api", { sleep }).catch((e) => e);
}

it("names the service it waited for, the cause and the rerun, and what stayed stopped (SW-1431)", async () => {
  const err = await failedRestart("exited");
  expect(err).toMatchObject({ code: "COMPOSE_UP_FAILED" });
  expect(err.message).toMatch(/capacity to start api\b/);
  expect(err.message).toContain("still stopped: mine-core");
  expect(err.message).toMatch(/cause is capacity, not the change/);
  expect(err.message).toMatch(/rerun/i);
});

it("says the released set runs again, not 'still stopped: none', when only compose's wait failed (SW-1431)", async () => {
  const err = await failedRestart("running");
  expect(err).toMatchObject({ code: "COMPOSE_UP_FAILED" });
  expect(err.message).toMatch(/capacity to start api\b/);
  expect(err.message).not.toContain("still stopped: none");
  expect(err.message).toContain("docker compose up --wait");
  expect(err.message).toContain("check their health (`werkmeister feature logs`)");
  expect(err.message).not.toMatch(/cause is capacity/);
  expect(err.message).toMatch(/rerun/i);
});
