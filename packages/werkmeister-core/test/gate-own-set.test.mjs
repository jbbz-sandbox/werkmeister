// SW-1640: a gate whose services together exceed the budget waited for room its own containers held, then
// ended `retry later`, the same way every time. The admission now says so at once, and the gate runs the
// rows in turns.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { formatGate, gateTests, readPrFiles, runGate } from "../dist/pr_lifecycle.js";
import { pinWerkmeisterRoot, withFixtureWorkspace, withSandboxHome } from "./fixtures.mjs";
import { clean, deps, gate, icmWorkspace, prFile, REGISTRY } from "./gate-helpers.mjs";

pinWerkmeisterRoot();

const lease = (feature, cpus) => ({
  feature,
  workspace: feature,
  startedAt: "2026-11-13T00:00:00Z",
  memory: 0,
  nanoCpus: cpus * 1e9,
});

/** Start `api` (1 CPU) for `mine` on a 6-CPU budget where *containers* already run; count the polls. */
const startBeside = (containers, budget = { cpus: 6, memory: "4g" }) =>
  withFixtureWorkspace(
    async () => {
      const { admitServiceStart } = await import("../dist/lifecycle.js");
      const { readLeases, readQueue } = await import("../dist/scheduler_state.js");
      let slept = 0;
      const err = await admitServiceStart("mine", readLeases().mine.workspace, "api", {
        sleep: async () => {
          slept++;
        },
        waitMs: 30_000,
      }).catch((e) => e);
      return { err, slept, queue: readQueue() };
    },
    { containers, queue: ["mine:0:api"], config: { budget } },
  );

test("a budget of CPUs alone names no memory (SW-1640)", async () => {
  const { err } = await startBeside([lease("mine", 5.5)], { cpus: 6 });
  assert.match(err.message, /needs 1 CPUs, .* hold 5\.5 CPUs, .* budget of 6 CPUs\./);
  assert.doesNotMatch(err.message, /GiB/);
});

test("a start that can't fit beside its own feature's containers fails at once, with the numbers and both ways out (SW-1640)", async () => {
  const { err, slept, queue } = await startBeside([lease("mine", 5.5)]);
  assert.equal(err?.code, "OWN_SET_FULL", String(err));
  assert.equal(slept, 0, "it never waited");
  assert.deepEqual(queue, [], "it left the queue");
  assert.match(err.message, /needs 1 CPUs, 1\.0 GiB/);
  assert.match(err.message, /already hold 5\.5 CPUs, 0\.0 GiB/);
  assert.match(err.message, /budget of 6 CPUs, 4\.0 GiB/);
  assert.match(err.message, /more memory/);
  assert.match(err.message, /skip_tests/);
  assert.doesNotMatch(err.message, /Exit 75|[Rr]erun/);
});

test("room the shared infra holds counts too: no wait frees it (SW-1640)", async () => {
  const { err, slept } = await startBeside([lease("mine", 3), lease("infra", 2.5)]);
  assert.equal(err?.code, "OWN_SET_FULL", String(err));
  assert.equal(slept, 0);
});

test("a start that fits beside its own containers once another workspace ends still waits (SW-1640)", async () => {
  const { err, slept } = await startBeside([lease("mine", 5), lease("other", 1)]);
  assert.equal(err?.code, "NO_CAPACITY", String(err));
  assert.equal(slept, 2);
});

/** Deps over a fake scheduler: each service costs *costs*, and a start over *budget* throws as admission does. */
function scheduler(costs, budget, up = []) {
  const events = [];
  const running = new Set(up);
  const held = () => [...running].reduce((n, s) => n + costs[s], 0);
  const d = deps([[/diff --name-only/, { stdout: "apps/api/x.ts\npackages/lib/x.ts\n" }]], {
    services: {
      ...REGISTRY.services,
      lib: { ...REGISTRY.services.lib, type: "api", test: "npm test -w lib" },
    },
    probe: async () => {
      events.push("baseline");
      return { ok: true, detail: "HTTP 200" };
    },
    startService: async (_ws, _feature, svc) => {
      if (running.has(svc)) return;
      if (held() + costs[svc] > budget)
        throw Object.assign(new Error(`${svc} can't fit beside its own set`), {
          code: "OWN_SET_FULL",
        });
      running.add(svc);
      events.push(`start ${svc}`);
    },
  });
  const run = d.run;
  d.run = async (bin, args, ...rest) => {
    const verb = bin === "docker" ? args[0] : "";
    if (verb === "ps") {
      const stdout = [...running].map((s) => `feat-${s}\trunning\n`).join("");
      return { code: 0, stderr: "", stdout };
    }
    if (verb === "stop")
      for (const c of args.slice(1)) {
        running.delete(c.replace("feat-", ""));
        events.push(`stop ${c.replace("feat-", "")}`);
      }
    const row = verb === "exec" && /npm test -w (\w+)$/.exec(args.at(-1));
    if (row) events.push(`test ${row[1]}`);
    return run(bin, args, ...rest);
  };
  return { d, events, running };
}

test("a gate whose services exceed the budget together runs their rows in turns and passes (SW-1640)", async () => {
  const ws = icmWorkspace();
  try {
    const { d, events, running } = scheduler({ api: 3, lib: 3 }, 5);
    const g = await gate(ws, d);
    const out = formatGate("app", g).join("\n");
    assert.equal(g.ok, true, out);
    // A service's baseline probe needs its container, so it runs before its turn ends.
    const turn = (s) => [`start ${s}`, `test ${s}`, "baseline", `stop ${s}`];
    assert.deepEqual(events, [...turn("api"), ...turn("lib")], out);
    assert.equal(running.size, 0);
    assert.match(out, /✓ containers: stopped feat-api to make room for lib/);
  } finally {
    clean(ws);
  }
});

test("a gate that ran in turns leaves nothing up for `pr open`, whose first start would then not fit (SW-1640)", async () => {
  const ws = icmWorkspace();
  try {
    const { d, running } = scheduler({ api: 3, lib: 3 }, 5);
    const g = await withSandboxHome(() =>
      runGate(ws, readPrFiles(ws)[0], d, { testsOnly: true, keepStarted: true }),
    );
    assert.equal(g.ok, true, formatGate("app", g).join("\n"));
    assert.deepEqual([...running], []);
  } finally {
    clean(ws);
  }
});

test("what compose starts beside the last turn's service stops with it, or the next gate finds no room (SW-1640)", async () => {
  const ws = icmWorkspace();
  try {
    fs.writeFileSync(
      path.join(ws, "compose.yml"),
      "services: { api: {}, db: {}, lib: { depends_on: [db] } }\n",
    );
    const { d, running } = scheduler({ api: 3, lib: 3, db: 1 }, 5);
    const start = d.startService;
    d.startService = async (...args) => {
      await start(...args);
      if (args[2] === "lib") running.add("db");
    };
    const g = await gate(ws, d);
    assert.equal(g.ok, true, formatGate("app", g).join("\n"));
    assert.deepEqual([...running], []);
  } finally {
    clean(ws);
  }
});

/** `pr gate --tests` over two worktrees, `app` (api) then `libs` (lib, with its own `lint:`). */
async function twoWorktrees(ws, { d }) {
  const of = (at, svc) => ({ services: [svc], path_mappings: { [at]: svc }, lint: "echo lint" });
  d.repos = { app: of("apps/api", "api"), libs: of("packages/lib", "lib") };
  const { run } = d;
  d.run = async (bin, args, ...rest) => {
    const r = await run(bin, args, ...rest);
    if (!args.includes("--name-only")) return r;
    const lib = path.basename(args[1]) === "libs";
    return { ...r, stdout: lib ? "packages/lib/x.ts\n" : "apps/api/x.ts\n" };
  };
  const g = await withSandboxHome(() => gateTests(ws, undefined, d));
  assert.equal(g.ok, true, g.lines.join("\n"));
  return g.lines.join("\n");
}

test("a lint-only container of the second worktree gets the first one's room too (SW-1640)", async () => {
  const ws = icmWorkspace({
    files: { app: prFile(), libs: prFile({ extra: "skip_tests:\n  lib: no tests\n" }) },
  });
  try {
    const s = scheduler({ api: 3, lib: 3 }, 5);
    const out = await twoWorktrees(ws, s);
    assert.deepEqual(s.events, ["start api", "test api", "stop api", "start lib", "stop lib"], out);
  } finally {
    clean(ws);
  }
});

test("a gate that has stopped all it held waits for another workspace's room, and starts its service once (SW-1640)", async () => {
  const ws = icmWorkspace({ files: { app: prFile(), libs: prFile() } });
  try {
    const s = scheduler({ api: 3, lib: 3 }, 5);
    const start = s.d.startService;
    s.d.startService = async (...args) => {
      const [, , svc, , noWait] = args;
      if (svc === "lib" && noWait && !s.running.has("api"))
        throw Object.assign(new Error("another workspace has the room"), { code: "NO_CAPACITY" });
      await start(...args);
    };
    const out = await twoWorktrees(ws, s);
    const turn = (svc) => [`start ${svc}`, `test ${svc}`, `stop ${svc}`];
    assert.deepEqual(s.events, [...turn("api"), ...turn("lib")], out);
  } finally {
    clean(ws);
  }
});

test("a database the first worktree's service started is stopped for the second one, a person's never (SW-1640)", async () => {
  for (const up of [[], ["db"]]) {
    const ws = icmWorkspace({ files: { app: prFile(), libs: prFile() } });
    try {
      fs.writeFileSync(
        path.join(ws, "compose.yml"),
        "services: { api: { depends_on: [db] }, db: {}, lib: {} }\n",
      );
      const s = scheduler({ api: 3, lib: up.length ? 4 : 4.5, db: 1 }, 5, up);
      const start = s.d.startService;
      s.d.startService = async (...args) => {
        await start(...args);
        if (args[2] === "api") s.running.add("db");
      };
      await twoWorktrees(ws, s);
      assert.deepEqual([...s.running], up);
    } finally {
      clean(ws);
    }
  }
});

test("a second worktree's gate stops what the first one's left up for `pr open` (SW-1640)", async () => {
  const ws = icmWorkspace({ files: { app: prFile(), libs: prFile() } });
  try {
    const s = scheduler({ api: 3, lib: 3 }, 5);
    const { events, running } = s;
    await twoWorktrees(ws, s);
    assert.deepEqual(events, [
      "start api",
      "test api",
      "stop api",
      "start lib",
      "test lib",
      "stop lib",
    ]);
    assert.deepEqual([...running], []);
  } finally {
    clean(ws);
  }
});

test("a container that was up before the gate is never stopped for a turn: the row fails, not as a retry (SW-1640)", async () => {
  const ws = icmWorkspace();
  try {
    const { d, events, running } = scheduler({ api: 3, lib: 3 }, 5, ["api"]);
    const g = await gate(ws, d);
    const out = formatGate("app", g).join("\n");
    assert.equal(g.ok, false, out);
    assert.equal(g.retry, undefined, out);
    assert.match(out, /✗ start lib: lib can't fit beside its own set/);
    assert.deepEqual([...running], ["api"]);
    assert.ok(!events.some((e) => e.startsWith("stop")), out);
  } finally {
    clean(ws);
  }
});
