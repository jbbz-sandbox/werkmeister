/**
 * `werkmeister budget starts` (SW-1763) on the built CLI, under a temp HOME. There is no daemon token, so the
 * command changes the list itself; "a daemon runs" is a local server that answers /api/status.
 */

import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { execAsync } from "../../lib/__tests__/helpers/exec_async.js";
import {
  fakeClaude,
  focusWorkspace,
  pathWithPs,
} from "../../lib/__tests__/helpers/live_session.js";

const CLI_DIR = path.resolve(fileURLToPath(import.meta.url), "../../../..");
/** Built by the `test` script. */
const MAIN = path.join(CLI_DIR, "dist/main.js");

const daemon = http.createServer((_, res) => {
  res.setHeader("content-type", "application/json");
  res.end("{}");
});
let running: string;
beforeAll(async () => {
  await new Promise<void>((resolve) => daemon.listen(0, "127.0.0.1", resolve));
  running = `http://127.0.0.1:${(daemon.address() as AddressInfo).port}`;
});
afterAll(() => daemon.close());

let home: string;
let root: string;
let PATH: string;
beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "budget-starts-")));
  root = path.join(home, "features");
  fs.mkdirSync(path.join(home, ".werkmeister"));
  fs.writeFileSync(
    path.join(home, ".werkmeister", "config.yaml"),
    `paths: { workspaces_root: ${root} }\n`,
  );
  for (const n of ["sw-1", "sw-2", "sw-3"]) focusWorkspace(root, n);
  PATH = pathWithPs(path.join(home, "ps-bin"));
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

const starts = (argv: string[], extra: Record<string, string> = {}) =>
  execAsync(process.execPath, [MAIN, "budget", "starts", ...argv], {
    cwd: home,
    env: {
      ...process.env,
      HOME: home,
      WERKMEISTER_CONFIG_FILE: path.join(home, ".werkmeister", "config.yaml"),
      WERKMEISTER_MCP_TOKEN: "",
      WERKMEISTER_HOST: running,
      WERKMEISTER_LAUNCHER: "",
      CLAUDE_CODE_ENTRYPOINT: "",
      TERM_PROGRAM: "",
      PATH,
      ...extra,
    },
  });
const file = () => path.join(home, ".werkmeister", "scheduler", "starts.json");
const saved = () => JSON.parse(fs.readFileSync(file(), "utf8"));
const names = () =>
  saved().entries.map((e: { workspace: string }) => path.relative(root, e.workspace));
async function add(...argv: string[]) {
  const res = await starts(["add", ...argv]);
  expect(res.status, res.stderr).toBe(0);
  return res.stdout;
}

it("add saves paths and folder names in the order given, with the cap", async () => {
  expect(await add(path.join(root, "sw-2"), "sw-1", "--cap", "3")).toContain("2 waiting to start");
  expect(names()).toEqual(["sw-2", "sw-1"]);
  expect(saved().entries.map((e: { cap: number }) => e.cap)).toEqual([3, 3]);
  expect(Date.now() - saved().added_at).toBeLessThan(60_000);
  await add("sw-3");
  expect(saved().entries[2].cap).toBeNull();
});

it("add saves the calling session's launcher", async () => {
  await add("sw-1");
  await starts(["add", "sw-2"], { TERM_PROGRAM: "vscode" });
  expect(saved().entries.map((e: { launcher: string }) => e.launcher)).toEqual([
    "terminal",
    "vscode",
  ]);
});

it("add leaves out a workspace with a live session, and says so", async () => {
  const claude = await fakeClaude();
  try {
    focusWorkspace(root, "sw-1", claude.pid);
    expect(await add("sw-1", "sw-2")).toContain("Left out sw-1: it already has a live session");
  } finally {
    claude.kill();
  }
  expect(names()).toEqual(["sw-2"]);
});

it("with no daemon add saves the list, says nothing starts, and exits 3; so does resume", async () => {
  const down = { WERKMEISTER_HOST: "http://127.0.0.1:9" };
  for (const argv of [["add", "sw-1"], ["resume"]]) {
    const res = await starts(argv, down);
    expect(res.status, argv[0]).toBe(3);
    expect(res.stderr).toContain(
      "Saved, but the werkmeister daemon isn't running, so nothing starts until it does: werkmeister infra connect",
    );
  }
  expect(names()).toEqual(["sw-1"]);
});

it("remove takes out one entry", async () => {
  await add("sw-1", "sw-2", "sw-3");
  expect((await starts(["remove", path.join(root, "sw-2")])).status).toBe(0);
  expect(names()).toEqual(["sw-1", "sw-3"]);
});

it("remove of a name not in the list exits 1", async () => {
  await add("sw-1");
  const res = await starts(["remove", "sw-9"]);
  expect(res.status).toBe(1);
  expect(res.stdout).toContain("sw-9 isn't on the list of wave starts");
  expect(names()).toEqual(["sw-1"]);
});

it("pause and resume", async () => {
  await add("sw-1");
  expect((await starts(["pause"])).status).toBe(0);
  expect(saved().paused).toBe(true);
  expect(await add("sw-2")).toContain("The list is paused: werkmeister budget starts resume");
  expect((await starts(["resume"])).status).toBe(0);
  expect(saved().paused).toBe(false);
});

it("clear empties the list, and keeps one that is starting", async () => {
  await add("sw-1", "sw-2");
  const list = saved();
  list.entries[0].state = "starting";
  fs.writeFileSync(file(), JSON.stringify(list));
  const res = await starts(["clear"]);
  expect(res.status).toBe(0);
  expect(res.stdout).toContain("Kept sw-1: it is starting right now");
  expect(names()).toEqual(["sw-1"]);
});

it("refuses a bad call with exit 1 and saves nothing", async () => {
  fs.mkdirSync(path.join(root, "plain"));
  for (const [argv, why] of [
    [["add"], "takes one or more workspaces"],
    [["add", "sw-1", "missing"], "No workspace at"],
    [["add", "sw-1", "plain"], "isn't labelled focus"],
    [["add", "sw-1", "--cap", "-1"], "use a whole number, 0 or more"],
    [["remove"], "takes one workspace"],
    [["remove", "sw-1", "sw-2"], "takes one workspace"],
    [["pause", "sw-1"], "takes no workspace"],
    [["clear", "--cap", "2"], "--cap goes with budget starts add"],
  ] as [string[], string][]) {
    const res = await starts(argv);
    expect(res.status, argv.join(" ")).toBe(1);
    // Commander's own refusals go to stderr, the CLI's errors to stdout.
    expect(res.stdout + res.stderr).toContain(why);
  }
  expect(fs.existsSync(file())).toBe(false);
});

it("an unreadable list exits 1 and stays as it is; clear replaces it", async () => {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), "{");
  const res = await starts(["add", "sw-1"]);
  expect(res.status).toBe(1);
  expect(res.stdout).toContain("Can't read the saved wave starts");
  expect(fs.readFileSync(file(), "utf8")).toBe("{");
  expect((await starts(["clear"])).status).toBe(0);
  expect(saved().entries).toEqual([]);
});
