/**
 * SW-1264: `pr gate --tests > log 2>&1` waiting on the start queue wrote one line and then nothing, so a healthy
 * wait read as a stall. Through the built CLI: a 6-CPU holder on a 6-CPU budget queues the gate's start of
 * `lib`, and the log, read while the gate still waits, gains a `still waiting` line each (fixture-short) interval.
 */
import { execFile, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it } from "vitest";
import { fixturePreset, seedFixture } from "werkmeister-core/fixture_workspace";

const MAIN = path.join(path.resolve(fileURLToPath(import.meta.url), "../../../.."), "dist/main.js");
const BEAT = /^\[info\] still waiting for capacity to start lib: queue position 1, /m;

let root: string;
let fx: ReturnType<typeof seedFixture>;

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gate-heartbeat-")));
  fx = seedFixture(root, {
    ...fixturePreset({ gate: true }),
    running: [], // lib is not running, so the gate must start it
    workspace: { autonomous: true },
    config: { budget: { cpus: 6 } },
    containers: [
      {
        feature: "holder",
        workspace: "holder",
        startedAt: "2026-11-13T00:00:00Z",
        memory: 0,
        nanoCpus: 6e9,
      },
    ],
  });
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

it("pr gate --tests writes a heartbeat to its redirected log while it waits in the queue", async () => {
  const env = { ...process.env, ...fx.env, WERKMEISTER_HEARTBEAT_MS: "300" };
  await promisify(execFile)(process.execPath, [MAIN, "workspace", "init", "--no-build"], {
    cwd: fx.workspace,
    env,
    timeout: 120_000,
  });

  // One file for stdout and stderr, as `> log 2>&1` gives the gate.
  const log = path.join(root, "gate-tests.log");
  const fd = fs.openSync(log, "w");
  const gate = spawn(process.execPath, [MAIN, "pr", "gate", "--tests"], {
    cwd: fx.workspace,
    env,
    stdio: ["ignore", fd, fd],
  });
  fs.closeSync(fd);
  const exited = new Promise((r) => gate.on("exit", r));
  const beats = () => (fs.readFileSync(log, "utf8").match(new RegExp(BEAT, "gm")) ?? []).length;
  try {
    const until = Date.now() + 60_000;
    while (beats() < 2 && Date.now() < until && gate.exitCode === null)
      await new Promise((r) => setTimeout(r, 100));
    const text = fs.readFileSync(log, "utf8");
    expect(gate.exitCode, text).toBeNull(); // read while the gate still waits
    expect(beats(), text).toBeGreaterThanOrEqual(2);
    expect(text.indexOf("Waiting for capacity to start lib: position 1")).toBeGreaterThanOrEqual(0);
    expect(text.indexOf("Waiting for capacity to start lib: position 1")).toBeLessThan(
      text.search(BEAT),
    );
    // SW-1529: who holds the budget and the longest wait, before the first heartbeat.
    const first = text.slice(0, text.search(BEAT));
    expect(first).toMatch(/up to (29|30) min/);
    expect(first).toContain("running: holder (6 CPUs");
  } finally {
    gate.kill("SIGTERM");
    await exited;
  }
}, 180_000);
