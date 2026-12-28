/**
 * SW-1563: Claude Code stops a background job by signalling every descendant of it, so `--detach` leaves the
 * gate no parent in the session. Through the built CLI, on a gate held in the start queue by a full budget.
 */
import { type ChildProcess, execFile, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it } from "vitest";
import { fixturePreset, seedFixture } from "werkmeister-core/fixture_workspace";
import { followDetached } from "../../lib/detach.js";

const MAIN = path.join(path.resolve(fileURLToPath(import.meta.url), "../../../.."), "dist/main.js");

let root: string;
let fx: ReturnType<typeof seedFixture>;
let env: NodeJS.ProcessEnv;

beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pr-detach-")));
  fx = seedFixture(root, {
    ...fixturePreset({ gate: true }),
    running: [], // lib is not running, so the gate must start it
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
  env = { ...process.env, ...fx.env, WERKMEISTER_HEARTBEAT_MS: "300" };
  await promisify(execFile)(process.execPath, [MAIN, "workspace", "init", "--no-build"], {
    cwd: fx.workspace,
    env,
    timeout: 120_000,
  });
}, 150_000);
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

/** `pr gate --tests --detach`, as the contract's background job runs it. */
function follow(): { child: ChildProcess; text: () => string; code: Promise<number | null> } {
  const child = spawn(process.execPath, [MAIN, "pr", "gate", "--tests", "--detach"], {
    cwd: fx.workspace,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  for (const s of [child.stdout, child.stderr])
    s.on("data", (d) => {
      out += d;
    });
  return { child, text: () => out, code: new Promise((r) => child.on("close", (c) => r(c))) };
}

async function until(what: string, done: () => boolean, text: () => string): Promise<void> {
  for (const end = Date.now() + 60_000; Date.now() < end; ) {
    if (done()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`timed out waiting for ${what}:\n${text()}`);
}

it("a detached gate outlives the command that started it, and the same command follows it to its exit code", async () => {
  const waiting = /still waiting for capacity to start lib/;
  const first = follow();
  let pid = 0;
  try {
    await until("the gate to wait", () => waiting.test(first.text()), first.text);
    pid = Number(/Started detached, pid (\d+)/.exec(first.text())?.[1]);
    expect(pid).toBeGreaterThan(0);
    first.child.kill("SIGKILL");
    await first.code;
    process.kill(pid, 0); // throws when the gate went with its follower
    // What every `feature up` of an ICM workspace does: the run must still be found.
    fs.rmSync(path.join(fx.workspace, ".werkmeister", ".gate"), { recursive: true, force: true });

    const second = follow();
    await until("the second follower", () => waiting.test(second.text()), second.text);
    expect(second.text()).toContain(`Following the run already going (pid ${pid})`);
    // From the run's start, not from where the second one joined.
    expect(second.text()).toContain(
      "Waiting for capacity to start lib: position 1, up to 240 min", // SW-1626
    );

    process.kill(pid, "SIGTERM");
    expect(await second.code, second.text()).toBe(143);
    expect(second.text()).toContain("gate stopped by SIGTERM");
    expect(fs.existsSync(path.join(fx.workspace, ".werkmeister", "gate-running"))).toBe(false);
  } finally {
    first.child.kill("SIGKILL");
    if (pid)
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // ended, as it should
      }
  }
}, 180_000);

it("a run whose follower was stopped before it recorded the run is still found", async () => {
  const run = spawn(process.execPath, [MAIN, "pr", "gate", "--tests"], {
    cwd: fx.workspace,
    env: { ...env, WERKMEISTER_DETACHED: "1" },
    stdio: "ignore",
  });
  const state = path.join(fx.workspace, ".werkmeister", "detached-pr-gate-tests.tmp");
  const log = path.join(fx.workspace, ".werkmeister", "logs", "detached-pr-gate-tests.log");
  fs.rmSync(state, { force: true });
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.writeFileSync(log, "");
  try {
    await until(
      "the run to record itself",
      () => fs.existsSync(state),
      () => "",
    );
    const next = follow();
    await until("the follower", () => /pid \d+/.test(next.text()), next.text);
    expect(next.text()).toContain(`Following the run already going (pid ${run.pid})`);
    run.kill("SIGTERM");
    expect(await next.code, next.text()).toBe(143);
  } finally {
    run.kill("SIGKILL");
  }
}, 60_000);

it("a detached gate that passes returns 0", async () => {
  const child = spawn(process.execPath, [MAIN, "pr", "gate", "--revert-only", "--detach"], {
    cwd: fx.workspace,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  for (const s of [child.stdout, child.stderr])
    s.on("data", (d) => {
      out += d;
    });
  expect(await new Promise((r) => child.on("close", r)), out).toBe(0);
  expect(out).toContain("not a grouped PR, nothing to check"); // its last line
}, 60_000);

it("a detached gate that ends in a retry says it gave up; one that isn't detached doesn't (SW-1626)", async () => {
  const config = fs.readFileSync(fx.configFile, "utf8");
  // Always under it, so the gate ends in a retry before it starts anything.
  const low = config.replace(/^( *)cpus: 6$/m, "$&\n$1free_memory: 100");
  expect(low).not.toBe(config);
  fs.writeFileSync(fx.configFile, low);
  try {
    const detached = follow();
    expect(await detached.code, detached.text()).toBe(75);
    expect(detached.text()).toContain(
      "`werkmeister pr gate --tests --detach` gave up (low memory)",
    );
    const plain = await promisify(execFile)(process.execPath, [MAIN, "pr", "gate", "--tests"], {
      cwd: fx.workspace,
      env,
    }).catch((e) => e);
    expect(plain.code).toBe(75);
    expect(plain.stdout).not.toContain("gave up");
  } finally {
    fs.writeFileSync(fx.configFile, config);
  }
}, 60_000);

it("a second call right after the first follows it, and a reused pid is never followed", async () => {
  const ws = path.join(root, "again");
  const state = path.join(ws, ".werkmeister", "detached-pr-gate.tmp");
  const script = path.join(root, "slow.mjs");
  fs.writeFileSync(script, "await new Promise((r) => setTimeout(r, 1500)); console.log('ran');");
  fs.mkdirSync(path.dirname(state), { recursive: true });
  // A killed run's leftover: its pid now belongs to this live process, which started at another time.
  const leftover = { pid: process.pid, start: "Thu Jan  1 00:00:00 1970", exit: null };
  fs.writeFileSync(state, JSON.stringify(leftover));
  const main = process.argv[1];
  try {
    process.argv[1] = script;
    const first = followDetached(ws, ["pr", "gate", "--detach"]);
    // The leftover is gone before the new run is recorded.
    const pidOf = () => fs.existsSync(state) && JSON.parse(fs.readFileSync(state, "utf8")).pid;
    await until(
      "a new run",
      () => pidOf() && pidOf() !== process.pid,
      () => "",
    );
    const pid = pidOf();
    const second = followDetached(ws, ["pr", "gate", "--detach"]);
    await Promise.all([first, second]);
    expect(pidOf()).toBe(pid);
  } finally {
    process.argv[1] = main as string;
  }
  const log = fs.readFileSync(path.join(ws, ".werkmeister/logs/detached-pr-gate.log"), "utf8");
  expect(log).toBe("ran\n");
}, 60_000);

it("a detached run keeps CLAUDECODE and no terminal, so a gate refuses it what it refuses an agent (SW-891)", async () => {
  const ws = path.join(root, "unit");
  const script = path.join(root, "probe.mjs");
  fs.writeFileSync(
    script,
    "await new Promise((r) => setTimeout(r, 300));" +
      "console.log(JSON.stringify([process.env.CLAUDECODE, process.stdin.isTTY ?? false, process.ppid, process.argv.slice(2)]));",
  );
  const [main, claude] = [process.argv[1], process.env.CLAUDECODE];
  try {
    process.argv[1] = script;
    process.env.CLAUDECODE = "1";
    // The probe records no exit code, as a killed run doesn't: that is a failure, never a pass.
    expect(await followDetached(ws, ["pr", "open", "--detach", "app"])).toBe(1);
  } finally {
    process.argv[1] = main as string;
    if (claude === undefined) delete process.env.CLAUDECODE;
    else process.env.CLAUDECODE = claude;
  }
  const log = fs.readFileSync(path.join(ws, ".werkmeister/logs/detached-pr-open-app.log"), "utf8");
  const [code, tty, ppid, args] = JSON.parse(log);
  expect([code, tty, args]).toEqual(["1", false, ["pr", "open", "app"]]);
  expect(ppid).not.toBe(process.pid);
});
