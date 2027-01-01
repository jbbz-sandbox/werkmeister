/**
 * SW-1740: rule 3 of pr-rules.md says an agent always gives a gate --detach, and only the text said so: twice an
 * agent left it out and nothing told it. The run now starts with a one-line reminder. A person's terminal gets none.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("werkmeister-core", () => ({
  gatePrs: vi.fn(),
  gateRevertOnly: vi.fn(),
  gateTests: vi.fn(),
  openPrs: vi.fn(),
}));
vi.mock("werkmeister-core/docker", () => ({ waitForDocker: vi.fn() }));
vi.mock("werkmeister-core/pr_guard", () => ({ findRecordRoot: () => "/features/ws" }));
vi.mock("werkmeister-core/pr_lifecycle", () => ({
  defaultDeps: vi.fn(),
  stopGateOnSignal: vi.fn(),
}));
vi.mock("../../lib/detach.js", () => ({
  followDetached: vi.fn(),
  recordDetached: () => process.env.WERKMEISTER_DETACHED === "1",
}));

import { gatePrs, gateRevertOnly, gateTests, openPrs } from "werkmeister-core";
import { withReporter } from "werkmeister-core/reporter";
import { run as runPr } from "../pr.js";

const stdinTty = process.stdin.isTTY;
const setTty = (value: boolean | undefined) =>
  Object.defineProperty(process.stdin, "isTTY", { value, configurable: true });

let logged: string[];
let loggedAtStart: string[];
const run = (args: Record<string, unknown>) =>
  withReporter(
    { passthrough: false, emit: (e) => logged.push(e.level === "raw" ? e.chunk : e.msg) },
    () => runPr({ repo: null, json: false, ...args }),
  );

beforeEach(() => {
  logged = [];
  loggedAtStart = [];
  vi.spyOn(console, "log").mockImplementation(() => {});
  for (const gate of [gatePrs, gateRevertOnly, gateTests, openPrs])
    vi.mocked(gate).mockImplementation(async () => {
      loggedAtStart = [...logged];
      return { ok: true, lines: [] };
    });
});
afterEach(() => {
  setTty(stdinTty);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const asAgent = () => {
  vi.stubEnv("CLAUDECODE", "1");
  setTty(undefined);
};

it.each([
  ["pr gate --tests", { action: "gate", tests: true }, gateTests],
  ["pr gate", { action: "gate" }, gatePrs],
  ["pr open", { action: "open" }, openPrs],
])(
  "%s run by an agent without --detach starts with a one-line reminder",
  async (name, args, gate) => {
    asAgent();
    await run(args);
    expect(gate).toHaveBeenCalled();
    expect(loggedAtStart).toEqual([expect.stringContaining(`${name} --detach`)]);
    expect(loggedAtStart[0]).not.toContain("\n");
  },
);

it("an agent of a harness that sets no CLAUDECODE is reminded too: it has no terminal", async () => {
  vi.stubEnv("CLAUDECODE", undefined);
  setTty(undefined);
  await run({ action: "gate", tests: true });
  expect(loggedAtStart).toEqual([expect.stringContaining("--detach")]);
});

it("CLAUDECODE alone marks an agent, and the command it names keeps the repo", async () => {
  asAgent();
  setTty(true);
  await run({ action: "gate", tests: true, repo: "app" });
  expect(loggedAtStart).toEqual([
    expect.stringContaining("`werkmeister pr gate app --tests --detach`"),
  ]);
});

it.each(["WERKMEISTER_DETACHED", "WERKMEISTER_NO_DETACH_REMINDER"])(
  "no reminder in a run with %s: it is detached, or can't be",
  async (name) => {
    asAgent();
    vi.stubEnv(name, "1");
    await run({ action: "gate", tests: true });
    expect(gateTests).toHaveBeenCalled();
    expect(logged).toEqual([]);
  },
);

it("a person's run in a terminal prints nothing new", async () => {
  vi.stubEnv("CLAUDECODE", undefined);
  setTty(true);
  await run({ action: "gate", tests: true });
  await run({ action: "open" });
  expect(gateTests).toHaveBeenCalled();
  expect(openPrs).toHaveBeenCalled();
  expect(logged).toEqual([]);
});

it("no reminder where --detach is refused or saves nothing: --json, --revert-only", async () => {
  asAgent();
  await run({ action: "gate", tests: true, json: true });
  await run({ action: "gate", revertOnly: true });
  expect(gateTests).toHaveBeenCalled();
  expect(gateRevertOnly).toHaveBeenCalled();
  expect(logged).toEqual([]);
});
