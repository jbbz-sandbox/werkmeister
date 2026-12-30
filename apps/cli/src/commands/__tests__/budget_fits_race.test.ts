import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, expect, it, vi } from "vitest";

// SW-1321: room frees between a poll's fit check and the why it prints. The stubs make that happen
// on the second poll: its fitsNow reads full, then capacityWait's own read finds the room free.
const s = vi.hoisted(() => ({ free: false, whys: 0, sessionsFill: false }));
vi.mock("werkmeister-core/config", () => ({ resolveWorkspace: (f: string) => f }));
vi.mock("werkmeister-core/budget_status", () => ({
  sessionsFull: async () => (s.sessionsFill && s.free ? { live: 4, limit: 4 } : null),
}));
vi.mock("../../lib/dotenv.js", () => ({ loadDotenv: () => ({ FEATURE: "sw-9-feature" }) }));
vi.mock("werkmeister-core/lifecycle", () => ({
  runningLeases: () => [],
  capacityWait: async () => {
    s.whys += 1;
    if (s.whys === 2) s.free = true;
    return `this start needs 1.0 GiB; free ${s.free ? "4.0" : "0.5"} GiB of the budget's 4.0 GiB`;
  },
}));
vi.mock("werkmeister-core/scheduler_state", () => ({
  loadBudget: async () => ({ cpus: Number.POSITIVE_INFINITY, memory: 4 * 2 ** 30 }),
  fitsNow: async () => ({
    fits: s.free,
    kind: s.free ? "admit" : "wait",
    cost: { cpus: 0, memory: 2 ** 30 },
    position: s.free ? 0 : 1,
    load: null,
    queued: 0,
  }),
}));
const { run } = await import("../budget_fits.js");

let ws = "";
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(ws, { recursive: true, force: true });
});

it("--wait never prints a second doesn't fit that shows the room free (SW-1321)", async () => {
  ws = fs.mkdtempSync(path.join(os.tmpdir(), "fits-race-"));
  vi.stubEnv("WERKMEISTER_FITS_POLL_MS", "1");
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  await run({ workspace: ws, wait: true });
  const out = log.mock.calls.map((c) => String(c[0])).join("\n");
  expect(out.match(/doesn't fit/g) ?? []).toHaveLength(1);
  expect(out).not.toMatch(/free 4\.0 GiB/);
  expect(out).toContain("fits: sw-9-feature");
});

it("a second check that fits, and so reserves room, is the answer even if sessions fill up then (SW-1485)", async () => {
  Object.assign(s, { free: false, whys: 1, sessionsFill: true });
  ws = fs.mkdtempSync(path.join(os.tmpdir(), "fits-race-"));
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new Error(`exit ${code}`);
  });
  await run({ workspace: ws });
  expect(s.whys).toBe(2);
  expect(log.mock.calls.map((c) => String(c[0]))).toEqual([
    expect.stringMatching(/^fits: sw-9-feature/),
  ]);
});
