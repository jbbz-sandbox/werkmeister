/**
 * `werkmeister budget fits` (SW-1220) on the built CLI, under a temp HOME. A stub docker lists no
 * containers, so nothing runs; room is taken by a reservation in `starting.json` instead.
 */

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { execAsync } from "../../lib/__tests__/helpers/exec_async.js";
import {
  fakeClaude,
  focusWorkspace,
  pathWithPs,
} from "../../lib/__tests__/helpers/live_session.js";

const CLI_DIR = path.resolve(fileURLToPath(import.meta.url), "../../../..");
/** Built by the `test` script. */
const MAIN = path.join(CLI_DIR, "dist/main.js");
const G = 2 ** 30;

let home: string;
let ws: string;
const starting = () => path.join(home, ".werkmeister", "scheduler", "starting.json");
const reserve = (memory: number) =>
  fs.writeFileSync(
    starting(),
    JSON.stringify({ other: { cost: { memory, cpus: 0 }, at: Date.now() } }),
  );

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "budget-fits-"));
  const dot = path.join(home, ".werkmeister");
  fs.mkdirSync(path.join(dot, "scheduler"), { recursive: true });
  fs.writeFileSync(path.join(dot, "config.yaml"), "budget:\n  memory: 4G\n  host_load_mac: 0\n");
  fs.writeFileSync(path.join(home, "docker"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  ws = path.join(home, "sw-9");
  fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
  fs.writeFileSync(path.join(ws, ".env"), "FEATURE=sw-9-feature\n");
  fs.writeFileSync(
    path.join(ws, "compose.yml"),
    "services:\n  api:\n    deploy:\n      resources:\n        reservations: { memory: 1G }\n",
  );
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

const env = (docker = path.join(home, "docker"), extra: Record<string, string> = {}) => ({
  ...process.env,
  HOME: home,
  WERKMEISTER_CONFIG_FILE: path.join(home, ".werkmeister", "config.yaml"),
  WERKMEISTER_MCP_TOKEN: "",
  PATH: path.dirname(process.execPath),
  WERKMEISTER_DOCKER_BIN: docker,
  ...extra,
});
const fits = (argv: string[], e = env()) =>
  execAsync(process.execPath, [MAIN, "budget", "fits", ws, ...argv], { cwd: home, env: e });

it("exits 0 when it fits, reserving its room under the feature name `feature up` uses", async () => {
  const res = await fits([]);
  expect(res.stdout).toContain("fits: sw-9-feature (needs 1.0 GiB)");
  expect(res.status).toBe(0);
  expect(starting().startsWith(home)).toBe(true);
  expect(JSON.parse(fs.readFileSync(starting(), "utf8"))).toHaveProperty(
    "sw-9-feature.cost.memory",
    G,
  );
});

it("exits 75 with what it needs against what is free when it doesn't fit", async () => {
  reserve(3.5 * G);
  const res = await fits([]);
  expect(res.status).toBe(75);
  expect(res.stdout).toContain("doesn't fit: sw-9-feature");
  expect(res.stdout).toContain("this start needs 1.0 GiB; free 0.5 GiB of the budget's 4.0 GiB");
  expect(res.stdout).not.toContain("Exit 75");
});

it("--json prints the answer as one JSON line", async () => {
  reserve(3.5 * G);
  const res = await fits(["--json"]);
  expect(res.status).toBe(75);
  expect(JSON.parse(res.stdout)).toEqual({
    feature: "sw-9-feature",
    workspace: ws,
    fits: false,
    kind: "wait",
    cpus: 0,
    memory: G,
    position: 1,
    queued: 0,
    load: null,
  });
});

it("--wait says why once and returns when the room frees", async () => {
  reserve(3.5 * G);
  // SW-1321: free the room once the child has said why, not after a fixed sleep its cold start can outrun.
  const child = spawn(process.execPath, [MAIN, "budget", "fits", ws, "--wait"], {
    cwd: home,
    env: env(undefined, { WERKMEISTER_FITS_POLL_MS: "50" }),
  });
  let stdout = "";
  child.stdout.on("data", (b: Buffer) => {
    const freeing = !stdout.includes("doesn't fit");
    stdout += b;
    if (freeing && stdout.includes("doesn't fit")) {
      // Atomic, so a poll never reads a half-written file.
      fs.writeFileSync(`${starting()}.tmp`, "{}");
      fs.renameSync(`${starting()}.tmp`, starting());
    }
  });
  const status = await new Promise<number | null>((r) => child.on("close", r));
  expect(status).toBe(0);
  expect(stdout.match(/doesn't fit/g) ?? []).toHaveLength(1);
  expect(stdout).toContain("fits: sw-9-feature");
}, 15_000);

/** `sessions: 3` with three focus sessions held by one stand-in claude, and *ws* a focus workspace waiting to start. */
async function threeSessions() {
  const root = path.join(home, "workspace");
  fs.appendFileSync(path.join(home, ".werkmeister", "config.yaml"), "  sessions: 3\n");
  const claude = await fakeClaude();
  for (const n of ["sw-1", "sw-2", "sw-3"]) focusWorkspace(root, n, claude.pid);
  const from = ws;
  ws = focusWorkspace(root, "sw-9");
  for (const f of [".env", "compose.yml"]) fs.copyFileSync(path.join(from, f), path.join(ws, f));
  return { claude, PATH: pathWithPs(path.join(home, "ps-bin")) };
}

it("exits 75 naming the session limit and reserves nothing; --sessions replaces the limit (SW-1485)", async () => {
  const { claude, PATH } = await threeSessions();
  try {
    const held = await fits([], env(undefined, { PATH }));
    expect(held.status, held.stderr).toBe(75);
    expect(held.stdout).toBe("doesn't fit yet: sessions 3 of 3\n");
    const json = await fits(["--json"], env(undefined, { PATH }));
    expect(json.status).toBe(75);
    expect(JSON.parse(json.stdout)).toEqual({
      feature: "sw-9-feature",
      workspace: ws,
      fits: false,
      kind: "sessions",
      sessions: { live: 3, limit: 3 },
    });
    expect(fs.existsSync(starting())).toBe(false);
    const over = await fits(["--sessions", "4"], env(undefined, { PATH }));
    expect(over.status, over.stdout).toBe(0);
    const bad = await fits(["--sessions", "3.5"], env(undefined, { PATH }));
    expect(bad.status).not.toBe(0);
    expect(bad.stderr).toContain("use a whole number, 0 or more.");
  } finally {
    claude.kill();
  }
});

it("--wait waits on the session limit, says so once and returns when a session ends (SW-1485)", async () => {
  const { claude, PATH } = await threeSessions();
  const child = spawn(process.execPath, [MAIN, "budget", "fits", ws, "--wait"], {
    cwd: home,
    env: env(undefined, { PATH, WERKMEISTER_FITS_POLL_MS: "50" }),
  });
  try {
    let stdout = "";
    child.stdout.on("data", (b: Buffer) => {
      stdout += b;
      if (stdout.includes("sessions 3 of 3")) claude.kill();
    });
    expect(await new Promise<number | null>((r) => child.on("close", r))).toBe(0);
    expect(stdout.match(/doesn't fit yet: sessions 3 of 3/g) ?? []).toHaveLength(1);
    expect(stdout).toContain("fits: sw-9-feature");
  } finally {
    child.kill();
    claude.kill();
  }
}, 15_000);

it("exits 1 when Docker can't be read, and when it is bigger than the whole budget", async () => {
  const noDocker = await fits([], env(path.join(home, "no-docker")));
  expect(noDocker.status).toBe(1);
  expect(noDocker.stderr).toContain("Docker unavailable");
  fs.writeFileSync(
    path.join(ws, "compose.yml"),
    "services:\n  api:\n    deploy:\n      resources:\n        reservations: { memory: 9G }\n",
  );
  const big = await fits([]);
  expect(big.status).toBe(1);
  expect(big.stdout).toContain("never fits: sw-9-feature");
});
