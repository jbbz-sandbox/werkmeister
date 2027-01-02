/**
 * `werkmeister budget status` (SW-186) reports the configured budget, the leases
 * and the Waiting queue from the scheduler's files. A temp HOME has no daemon
 * token, so the queue is read in-process, not over HTTP.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { execAsync } from "../../lib/__tests__/helpers/exec_async.js";
import {
  fakeClaude,
  focusWorkspace,
  pathWithPs,
} from "../../lib/__tests__/helpers/live_session.js";
import { hostLoadText } from "../budget.js";

const CLI_DIR = path.resolve(fileURLToPath(import.meta.url), "../../../..");
/** Built by the `test` script. */
const MAIN = path.join(CLI_DIR, "dist/main.js");

let home: string;
beforeAll(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "budget-"));
  const dot = path.join(home, ".werkmeister");
  fs.mkdirSync(path.join(dot, "scheduler"), { recursive: true });
  fs.writeFileSync(
    path.join(dot, "config.yaml"),
    "budget:\n  memory: 8G\n  cpus: 4\n  host_load: 6\n  preempt: false\n",
  );
  fs.writeFileSync(
    path.join(dot, "scheduler", "leases.json"),
    JSON.stringify({ beta: { slot: 2, workspace: "/ws/beta" }, alpha: { slot: 1, workspace: "" } }),
  );
  // eps waits 12 min for cli (SW-675): its need and wait show.
  const eps = path.join(home, "eps");
  fs.mkdirSync(path.join(eps, ".werkmeister"), { recursive: true });
  fs.writeFileSync(
    path.join(eps, "compose.yml"),
    "services:\n  cli:\n    deploy:\n      resources:\n        limits: { cpus: '1' }\n        reservations: { memory: 1G }\n",
  );
  fs.writeFileSync(
    path.join(dot, "scheduler", "leases.json"),
    JSON.stringify({
      beta: { slot: 2, workspace: "/ws/beta" },
      alpha: { slot: 1, workspace: "" },
      eps: { slot: 3, workspace: eps },
    }),
  );
  fs.writeFileSync(
    path.join(dot, "scheduler", "queue.json"),
    JSON.stringify(["gamma", "delta", "eps"]),
  );
});
// Per test (SW-1124): the text rounds the wait to minutes, so a `since` from beforeAll read "13 min"
// once the file had run 30 s, as on a loaded host. 11.5 min reads "12 min" for a whole minute of CLI start.
beforeEach(() => {
  fs.writeFileSync(
    path.join(home, "eps", ".werkmeister", "waiting.json"),
    JSON.stringify({
      position: 3,
      reason: "waiting for capacity",
      services: ["cli"],
      since: new Date(Date.now() - 11.5 * 60_000).toISOString(),
    }),
  );
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

const env = () => ({
  ...process.env,
  HOME: home,
  WERKMEISTER_CONFIG_FILE: path.join(home, ".werkmeister", "config.yaml"),
  WERKMEISTER_MCP_TOKEN: "",
  PATH: path.dirname(process.execPath),
  // A missing docker: Running reads as unavailable on every host, and no call reaches the real
  // engine (node's dir can hold docker too, e.g. /usr/local/bin with OrbStack).
  WERKMEISTER_DOCKER_BIN: path.join(home, "no-docker"),
});
const budget = (...argv: string[]) =>
  execAsync(process.execPath, [MAIN, "budget", "status", ...argv], { cwd: home, env: env() });

it("shows the live focus sessions against budget.sessions, 4 when it isn't set (SW-1485)", async () => {
  const root = path.join(home, "sessions-root");
  const config = path.join(home, ".werkmeister", "sessions.yaml");
  const e = {
    ...env(),
    WERKMEISTER_CONFIG_FILE: config,
    PATH: pathWithPs(path.join(home, "ps-bin")),
  };
  const status = async (budgetYaml: string, ...argv: string[]) => {
    fs.writeFileSync(config, `paths: { workspaces_root: ${root} }\nbudget: ${budgetYaml}\n`);
    const res = await execAsync(process.execPath, [MAIN, "budget", "status", ...argv], {
      cwd: home,
      env: e,
    });
    expect(res.status, res.stderr).toBe(0);
    return res.stdout;
  };
  const claude = await fakeClaude();
  try {
    for (const n of ["sw-1", "sw-2", "sw-3"]) focusWorkspace(root, n, claude.pid);
    // Not a PR file, so listing it warns; the warning must stay out of the JSON.
    const out = path.join(focusWorkspace(root, "sw-4"), "stages", "04_propose", "output");
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, "pr-body.md"), "no frontmatter\n");
    expect(await status("{ memory: 8G, sessions: 3 }")).toMatch(/^Sessions: 3 of 3$/m);
    expect(JSON.parse(await status("{ memory: 8G, sessions: 3 }", "--json")).sessions).toEqual({
      live: 3,
      limit: 3,
    });
    expect(await status("{ memory: 8G }")).toMatch(/^Sessions: 3 of 4$/m);
    expect(await status("{ memory: 8G, sessions: 0 }")).toMatch(/^Sessions: 3 \(no limit\)$/m);
  } finally {
    claude.kill();
  }
});

const start = (workspace: string, state: string, reason: string, over = {}) => ({
  workspace: `/ws/${workspace}`,
  launcher: "terminal",
  cap: null,
  state,
  reason,
  launched_at: null,
  ...over,
});

it("budget status lists the wave starts with their reasons (SW-1763)", async () => {
  const file = path.join(home, ".werkmeister", "scheduler", "starts.json");
  const save = (starts: unknown) => fs.writeFileSync(file, JSON.stringify(starts));
  const block = async () => {
    const res = await budget();
    expect(res.status, res.stderr).toBe(0);
    return /^Wave starts[\s\S]*?(?=^Slots)/m.exec(res.stdout)?.[0].trimEnd().split("\n");
  };
  const entries = [
    start("sw-1", "started", "in tmux", { attach: "tmux attach -t '=sw-1'" }),
    start("sw-2", "needs-person", "open but hasn't begun"),
    start("sw-3", "waiting", "sessions 3 of 3", { cap: 3 }),
    start("sw-4", "waiting", "after sw-3", { cap: 0 }),
    start("sw-5", "starting", "its window closed before the session began"),
    start("sw-6", "not-confirmed", "no session after 60 s", { attach: "tmux attach -t '=sw-6'" }),
  ];
  const lines = [
    "  1. sw-1  started in tmux  attach: tmux attach -t '=sw-1'",
    "  2. sw-2  needs a person: open but hasn't begun",
    "  3. sw-3  waiting: sessions 3 of 3 (cap 3)",
    "  4. sw-4  waiting: after sw-3 (cap off)",
    "  5. sw-5  starting: its window closed before the session began",
    "  6. sw-6  not confirmed: no session after 60 s  attach: tmux attach -t '=sw-6'",
  ];
  try {
    expect(await block()).toBeUndefined();
    const fresh = { paused: false, checked_at: Date.now(), entries };
    save(fresh);
    expect(await block()).toEqual(["Wave starts:", ...lines]);
    expect(JSON.parse((await budget("--json")).stdout).starts).toEqual(fresh);

    save({ paused: true, checked_at: Date.now() - 12.2 * 60_000, entries });
    expect(await block()).toEqual([
      "Wave starts (paused):",
      ...lines,
      "  Last checked 12 min ago. Is the daemon running? werkmeister daemon status",
    ]);

    // A wave added just now, long after the last one's final check: the daemon has had no time to look yet.
    save({ paused: false, checked_at: 1, added_at: Date.now(), entries });
    expect(await block()).toEqual(["Wave starts:", ...lines]);
    save({ paused: false, checked_at: null, added_at: Date.now() - 3 * 60_000, entries });
    expect((await block())?.at(-1)).toBe(
      "  Not checked yet. Is the daemon running? werkmeister daemon status",
    );

    // Nothing waits any more, so an old check is no sign of trouble.
    save({ paused: false, checked_at: 1, entries: entries.slice(0, 1) });
    expect(await block()).toEqual(["Wave starts:", lines[0]]);

    fs.writeFileSync(file, "{");
    expect(await block()).toEqual([expect.stringContaining("the saved list can't be read")]);
    expect(JSON.parse((await budget("--json")).stdout).starts).toBeNull();
  } finally {
    fs.rmSync(file, { force: true });
  }
});

/** Built by turbo before this package: the CLI devDepends on werkmeister-mcp. */
const MCP_DIR = path.resolve(CLI_DIR, "../werkmeister-mcp");
// Run from MCP_DIR so the SDK's bare specifiers resolve from its node_modules.
const CALL_BUDGET_TOOL = `
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "./dist/server.js";
const [c, s] = InMemoryTransport.createLinkedPair();
await createServer().connect(s);
const client = new Client({ name: "budget.test", version: "0" });
await client.connect(c);
const res = await client.callTool({ name: "budget", arguments: {} });
console.log(JSON.stringify(res.structuredContent));
process.exit(0);
`;

// SW-1006: the views read the `budget` tool; it must say what `budget status --json` says.
it("the budget MCP tool returns the same data as budget status --json", async () => {
  const [cli, tool] = await Promise.all([
    budget("--json"),
    execAsync(process.execPath, ["--input-type=module", "-e", CALL_BUDGET_TOOL], {
      cwd: MCP_DIR,
      env: env(),
    }),
  ]);
  expect(cli.status, cli.stderr).toBe(0);
  expect(tool.status, tool.stderr).toBe(0);
  // waited_ms ticks and the load readings move between the two reads; every other field must match exactly.
  type Reading = { load: number | null; limit: number } | null;
  const live = (r: Reading) => r && { ...r, load: typeof r.load };
  const steady = (o: {
    waiters: { waited_ms: number }[];
    host_load: { vm: Reading; mac: Reading };
  }) => ({
    ...o,
    waiters: o.waiters.map((w) => ({ ...w, waited_ms: Math.round(w.waited_ms / 60_000) })),
    host_load: { vm: live(o.host_load.vm), mac: live(o.host_load.mac) },
  });
  const fromTool = JSON.parse(tool.stdout.trim().split("\n").at(-1) ?? "");
  expect(steady(fromTool)).toEqual(steady(JSON.parse(cli.stdout)));
  expect(fromTool.waiters).toHaveLength(3);
});

it("prints the budget, leases and Waiting queue as JSON", async () => {
  const res = await budget("--json");
  expect(res.status, res.stderr).toBe(0);
  const out = JSON.parse(res.stdout);
  expect(out).toMatchObject({
    budget: { memory: 8 * 2 ** 30, cpus: 4, preempt: false },
    host_load: { vm: { limit: 6 }, mac: null },
    leases: { beta: { slot: 2, workspace: "/ws/beta" }, alpha: { slot: 1, workspace: "" } },
    waiting: ["gamma", "delta", "eps"],
    running: null,
  });
  // T9. SW-675: each waiter's need, in admission order.
  expect(out.waiters.map((w: { feature: string }) => w.feature)).toEqual(["gamma", "delta", "eps"]);
  expect(out.waiters[2]).toMatchObject({
    position: 3,
    services: ["cli"],
    cpus: 1,
    memory: 2 ** 30,
    gate: false,
  });
  expect(out.waiters[2].waited_ms).toBeGreaterThanOrEqual(11.5 * 60_000);
  expect(out.waiters[0]).toMatchObject({ services: null, cpus: null, waited_ms: 0 });
});

it("lists slots in slot order and the queue in start order", async () => {
  const res = await budget();
  expect(res.status, res.stderr).toBe(0);
  expect(res.stdout).toMatch(
    /Budget: 8 GiB memory, 4 CPUs, host load [\d.]+ \(limit 6\), preemption off/,
  );
  expect(res.stdout).toMatch(/Slots:\n {2}1 {2}alpha\n {2}2 {2}beta {2}\/ws\/beta\n/);
  expect(res.stdout).toContain("Running: docker unavailable");
  expect(res.stdout).toMatch(
    /Waiting:\n {2}1\. gamma {2}whole feature\n {2}2\. delta {2}whole feature\n {2}3\. eps {2}cli \(1 CPUs, 1\.0 GiB\) {2}waited 12 min/,
  );
});

// SW-728: the line showed the limit as `host load 24`, a reading. SW-888: macOS and Windows read the Docker VM.
// SW-1236: each reading sits beside its own limit, and macOS adds the Mac's.
it("prints each load reading beside its limit, and names where it was read", () => {
  const vm = { load: 3.14, limit: 24 };
  expect(hostLoadText({ vm, mac: null }, "linux")).toBe("host load 3.1 (limit 24)");
  expect(hostLoadText({ vm, mac: { load: 309, limit: 48 } }, "darwin")).toBe(
    "Docker VM load 3.1 (limit 24), Mac load 309 (limit 48)",
  );
  expect(hostLoadText({ vm: { load: null, limit: 0 }, mac: null }, "win32")).toBe(
    "Docker VM load unknown (limit off)",
  );
});

// SW-1236: `host_load: 24` was the limit, read for hours as the load while the Mac sat at 309.
it("--json gives each load's reading apart from its limit", async () => {
  const res = await budget("--json");
  expect(res.status, res.stderr).toBe(0);
  const { host_load } = JSON.parse(res.stdout);
  expect(host_load).toEqual({ vm: { load: expect.any(Number), limit: 6 }, mac: null });
});

it("on macOS --json adds the Mac's own load and budget.host_load_mac's default, 4 × cores", async () => {
  // The CLI as macOS runs it: process.platform darwin, set before main.js loads.
  const darwin = 'data:text/javascript,Object.defineProperty(process,"platform",{value:"darwin"})';
  const res = await execAsync(
    process.execPath,
    ["--import", darwin, MAIN, "budget", "status", "--json"],
    {
      cwd: home,
      env: env(),
    },
  );
  expect(res.status, res.stderr).toBe(0);
  const { host_load } = JSON.parse(res.stdout);
  // No docker: the VM's reading is unknown, never a number that could pass for it.
  expect(host_load).toEqual({
    vm: { load: null, limit: 6 },
    mac: { load: expect.any(Number), limit: 4 * os.availableParallelism() },
  });
});
