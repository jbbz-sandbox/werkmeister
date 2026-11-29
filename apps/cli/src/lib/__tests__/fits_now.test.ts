/**
 * SW-1220: `fitsNow` gives `budget fits` the answer admission would give a plain `up`, with nobody
 * queued, and a fit reserves its room so the next check counts a session not yet at `feature up`.
 * Running leases are passed in, so no Docker is faked; the scheduler files are real, under a temp HOME.
 */

import * as fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import nodeOs, * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { admit, type Budget, type Lease } from "werkmeister-core/scheduler";
import {
  enqueue,
  featureCost,
  fitsNow,
  startingPath,
  waiters,
  writeLeases,
} from "werkmeister-core/scheduler_state";

const G = 2 ** 30;
let tmp: string;
const budget: Budget = { memory: 8 * G, cpus: Infinity, preempt: false };
/** 6 GiB already running, so 2 GiB is free. */
const running: Lease[] = [
  { feature: "big", cost: { memory: 6 * G, cpus: 0 }, rank: "working", busy: false },
];

function workspace(name: string, memory: string): string {
  const ws = path.join(tmp, name);
  fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
  fs.writeFileSync(
    path.join(ws, "compose.yml"),
    `services:\n  api:\n    deploy:\n      resources:\n        reservations: { memory: ${memory} }\n`,
  );
  return ws;
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fits-"));
  fs.writeFileSync(path.join(tmp, "config.yaml"), "budget:\n  host_load_mac: 0\n");
  vi.stubEnv("WERKMEISTER_CONFIG_FILE", path.join(tmp, "config.yaml"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

it("fits and doesn't fit exactly where admission admits and waits", async () => {
  const small = workspace("small", "1G");
  const large = workspace("large", "4G");
  for (const [f, ws, fits] of [
    ["large", large, false],
    ["small", small, true],
  ] as const) {
    const req = { feature: f, cost: featureCost(ws), byPerson: false };
    expect(admit(budget, running, waiters([], running), req).kind).toBe(fits ? "admit" : "wait");
    expect(await fitsNow(f, ws, running, budget)).toMatchObject({
      fits,
      kind: fits ? "admit" : "wait",
    });
  }
});

it("a fit reserves its room under the temp HOME until its containers run", async () => {
  const first = workspace("first", "1G");
  const second = workspace("second", "1.5G");
  expect((await fitsNow("first", first, running, budget)).fits).toBe(true);
  expect(startingPath().startsWith(tmp)).toBe(true);
  expect(JSON.parse(fs.readFileSync(startingPath(), "utf8"))).toHaveProperty(
    "first.cost.memory",
    G,
  );
  // 6 running + 1 reserved + 1.5 = 8.5 GiB > 8; without the reservation 7.5 GiB would fit.
  expect((await fitsNow("second", second, running, budget)).fits).toBe(false);
  // first's containers run now, costing what it reserved: the reservation no longer counts on top.
  const up: Lease = {
    feature: "first",
    cost: { memory: G, cpus: 0 },
    rank: "working",
    busy: false,
  };
  const smaller = workspace("smaller", "0.5G");
  expect((await fitsNow("smaller", smaller, [...running, up], budget)).fits).toBe(true);
});

it("never fits past a queued waiter, even where admission would backfill", async () => {
  const waiter = workspace("waiter", "4G");
  const small = workspace("small", "1G");
  writeLeases({ waiter: { slot: 1, workspace: waiter } });
  await enqueue("waiter", waiter);
  const fit = await fitsNow("small", small, running, budget);
  expect(fit).toMatchObject({ fits: false, kind: "wait", queued: 1 });
  expect(fs.existsSync(startingPath()) && fs.readFileSync(startingPath(), "utf8")).not.toContain(
    "small",
  );
});

it("a workspace that starts no containers fits past the queue, but not over the Mac's load limit", async () => {
  const waiter = workspace("waiter", "4G");
  writeLeases({ waiter: { slot: 1, workspace: waiter } });
  await enqueue("waiter", waiter);
  const none = path.join(tmp, "none");
  fs.mkdirSync(path.join(none, ".werkmeister"), { recursive: true });
  fs.writeFileSync(
    path.join(none, "compose.yml"),
    "services:\n  api:\n    profiles: [on-demand]\n",
  );
  expect(await fitsNow("none", none, running, budget)).toMatchObject({ fits: true, queued: 1 });
  fs.writeFileSync(path.join(tmp, "config.yaml"), "budget:\n  host_load_mac: 1\n");
  const real = process.platform;
  Object.defineProperty(process, "platform", { value: "darwin" });
  const spy = vi.spyOn(nodeOs, "loadavg").mockReturnValue([5, 5, 5]);
  syncBuiltinESMExports();
  try {
    expect(await fitsNow("none", none, running, budget)).toMatchObject({
      fits: false,
      kind: "wait",
    });
  } finally {
    Object.defineProperty(process, "platform", { value: real });
    spy.mockRestore();
    syncBuiltinESMExports();
  }
});

it("doesn't fit while the Mac's load is over budget.host_load_mac, and reports the load and limit", async () => {
  fs.writeFileSync(path.join(tmp, "config.yaml"), "budget:\n  host_load_mac: 1\n");
  const real = process.platform;
  Object.defineProperty(process, "platform", { value: "darwin" });
  const spy = vi.spyOn(nodeOs, "loadavg").mockReturnValue([5, 5, 5]);
  syncBuiltinESMExports();
  try {
    const fit = await fitsNow("small", workspace("small", "1G"), running, budget);
    expect(fit).toMatchObject({ fits: false, kind: "wait", load: { load: 5, limit: 1 } });
  } finally {
    Object.defineProperty(process, "platform", { value: real });
    spy.mockRestore();
    syncBuiltinESMExports();
  }
});
