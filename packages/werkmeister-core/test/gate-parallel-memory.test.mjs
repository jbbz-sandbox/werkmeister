// SW-1351: gates in two workspaces each passed the start-time memory check, then ran their test rows
// together and Claude Code killed one for low memory. A row counts the rows already running.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { dotDir, sandboxHome } from "../dist/config.js";
import { othersReserved, rowMemory, waitForRowMemory } from "../dist/gate_rows.js";
import { readPrFiles, runGate } from "../dist/pr_lifecycle.js";
import { withReporter } from "../dist/reporter.js";
import { withSandboxHome } from "./fixtures.mjs";
import { bare, clean, DIFF_API, deps, icmWorkspace } from "./gate-helpers.mjs";

const GIB = 2 ** 30;
const ROW_EXEC = /^docker exec (feat2?)-api sh -c npm test -w api$/;

/** A workspace of *feature* whose api container reserves 2 GiB for its row (its compose memory limit). */
function workspace(feature = "feat") {
  const ws = icmWorkspace();
  fs.writeFileSync(
    path.join(ws, "compose.yml"),
    `services:\n  api:\n    container_name: ${feature}-api\n    deploy:\n      resources:\n        limits:\n          memory: 2G\n`,
  );
  fs.writeFileSync(path.join(ws, ".env"), `FEATURE=${feature}\nSANDBOX_SLOT=1\n`);
  const yml = path.join(dotDir(ws), "workspace.yml");
  fs.writeFileSync(
    yml,
    fs.readFileSync(yml, "utf8").replace("feature: feat", `feature: ${feature}`),
  );
  return ws;
}

const rowsDir = () => path.join(sandboxHome(), "gate-rows");
const rowFiles = () => (fs.existsSync(rowsDir()) ? fs.readdirSync(rowsDir()) : []);

/**
 * Deps whose test row logs "<name> start"/"<name> end", calls *onStart*, returns *result* once *until*
 * resolves; *free* GiB of 16 available.
 */
function gateDeps(name, log, opts) {
  const { free, until = Promise.resolve(), sleep = async () => {}, onStart = () => {} } = opts;
  const { result = { code: 0 } } = opts;
  const d = deps([DIFF_API, [/^docker ps/, { stdout: "feat-api\nfeat2-api\n" }]], {
    hostMemory: () => ({ free: free * GIB, total: 16 * GIB }),
    sleep: async (ms) => {
      log.push(`${name} waits`);
      await sleep(ms);
    },
  });
  const run = d.run;
  d.run = async (bin, args) => {
    if (!ROW_EXEC.test([bin, ...bare(args)].join(" "))) return run(bin, args);
    log.push(`${name} start`);
    onStart();
    await until;
    log.push(`${name} end`);
    return { stdout: "", stderr: "", ...result };
  };
  return d;
}

const testOk = (g) => g.checks.find((c) => c.name === "test api")?.ok;

test("runGate: of two gates starting together, the second's test row waits for the first's room (SW-1351)", async () => {
  const [a, b] = [workspace("feat"), workspace("feat2")];
  const log = [];
  let releaseA;
  const aDone = new Promise((r) => {
    releaseA = r;
  });
  let aStarted;
  const aRunning = new Promise((r) => {
    aStarted = r;
  });
  try {
    await withSandboxHome(async () => {
      // 5 GiB free of 16, floor 15% = 2.4 GiB: room for one 2 GiB row (3 left), not two (1 left).
      const ga = runGate(
        a,
        readPrFiles(a)[0],
        gateDeps("A", log, { free: 5, until: aDone, onStart: aStarted }),
      );
      await aRunning;
      assert.deepEqual(
        rowFiles(),
        [`feat-api-${process.pid}.json`],
        "A's row holds its reservation",
      );
      // B's first wait frees A's row; a B row that never waited frees it too, so the run ends either way.
      const db = gateDeps("B", log, {
        free: 5,
        onStart: () => releaseA(),
        sleep: async () => {
          releaseA();
          await new Promise((r) => setImmediate(r));
        },
      });
      const [ra, rb] = await Promise.all([ga, runGate(b, readPrFiles(b)[0], db)]);
      assert.equal(testOk(ra), true);
      assert.equal(testOk(rb), true);
      assert.deepEqual(rowFiles(), [], "both rows released their reservations");
    });
    assert.deepEqual(log.slice(0, 2), ["A start", "B waits"]);
    assert.ok(log.indexOf("B start") > log.indexOf("A end"), log.join(", "));
  } finally {
    clean(a);
    clean(b);
  }
});

test("runGate: a gate alone with room starts its test row with no added wait (SW-1351)", async () => {
  const ws = workspace();
  const log = [];
  try {
    await withSandboxHome(async () => {
      const g = await runGate(ws, readPrFiles(ws)[0], gateDeps("A", log, { free: 8 }));
      assert.equal(testOk(g), true);
      assert.deepEqual(rowFiles(), []);
    });
    assert.deepEqual(log, ["A start", "A end"]);
  } finally {
    clean(ws);
  }
});

test("runGate: a gate alone never waits on row memory, however tight, as before SW-1351", async () => {
  const ws = workspace();
  const log = [];
  try {
    await withSandboxHome(async () => {
      // 3 GiB free less its 2 GiB is under the 2.4 GiB floor: only other gates' rows make a row wait.
      const g = await runGate(ws, readPrFiles(ws)[0], gateDeps("A", log, { free: 3 }));
      assert.equal(testOk(g), true);
    });
    assert.deepEqual(log, ["A start", "A end"]);
  } finally {
    clean(ws);
  }
});

test("runGate: a red row releases its reservation too (SW-1351)", async () => {
  const ws = workspace();
  try {
    await withSandboxHome(async () => {
      const d = gateDeps("A", [], { free: 8, result: { code: 1, stdout: "# fail 1\n" } });
      const g = await runGate(ws, readPrFiles(ws)[0], d);
      assert.equal(testOk(g), false);
      assert.deepEqual(rowFiles(), []);
    });
  } finally {
    clean(ws);
  }
});

test("runGate: a row whose exec throws releases its reservation (SW-1351)", async () => {
  const ws = workspace();
  try {
    await withSandboxHome(async () => {
      const d = gateDeps("A", [], {
        free: 8,
        onStart: () => {
          throw new Error("docker gone");
        },
      });
      await assert.rejects(runGate(ws, readPrFiles(ws)[0], d), /docker gone/);
      assert.deepEqual(rowFiles(), []);
    });
  } finally {
    clean(ws);
  }
});

test("runGate: room that never comes leaves the row unrun after 10 min and asks for a rerun (SW-1351)", async () => {
  const ws = workspace();
  const log = [];
  try {
    await withSandboxHome(async () => {
      // Another gate's live row, held for good: this process's own pid, fresh.
      fs.mkdirSync(rowsDir(), { recursive: true });
      fs.writeFileSync(
        path.join(rowsDir(), "other-api.json"),
        JSON.stringify({ memory: 2 * GIB, pid: process.pid }),
      );
      const g = await runGate(ws, readPrFiles(ws)[0], gateDeps("A", log, { free: 5 }));
      assert.equal(g.retry, true);
      const row = g.checks.find((c) => c.name === "test api");
      assert.equal(
        row.detail,
        "not run: 5.0 GiB available, other gates' test rows hold 2.0 GiB, this row needs 2.0 GiB, under budget.free_memory 15%, after 10 min: rerun",
      );
    });
    assert.equal(log.filter((l) => l === "A waits").length, 40);
    assert.equal(log.includes("A start"), false);
  } finally {
    clean(ws);
  }
});

test("runGate: budget.free_memory 0 turns the row wait off (SW-1351)", async () => {
  const ws = workspace();
  const log = [];
  try {
    await withSandboxHome(
      async () => {
        fs.mkdirSync(rowsDir(), { recursive: true });
        fs.writeFileSync(
          path.join(rowsDir(), "other-api.json"),
          JSON.stringify({ memory: 2 * GIB, pid: process.pid }),
        );
        await runGate(ws, readPrFiles(ws)[0], gateDeps("A", log, { free: 5 }));
      },
      { config: "budget:\n  free_memory: 0\n" },
    );
    assert.deepEqual(log, ["A start", "A end"]);
  } finally {
    clean(ws);
  }
});

test("othersReserved: counts live rows; a stale file, a dead pid, junk and its own file count nothing (SW-1351)", async () => {
  await withSandboxHome(async () => {
    fs.mkdirSync(rowsDir(), { recursive: true });
    const put = (name, body) => fs.writeFileSync(path.join(rowsDir(), name), body);
    put("live-api.json", JSON.stringify({ memory: GIB, pid: process.pid }));
    put(`own-api-${process.pid}.json`, JSON.stringify({ memory: 4 * GIB, pid: process.pid }));
    // 2^22 is over every platform's pid_max, so no process has it.
    put("dead-api.json", JSON.stringify({ memory: 8 * GIB, pid: 2 ** 22 }));
    put("junk-api.json", "{");
    put("stale-api.json", JSON.stringify({ memory: 16 * GIB, pid: process.pid }));
    const old = new Date(Date.now() - 4 * 60_000);
    fs.utimesSync(path.join(rowsDir(), "stale-api.json"), old, old);
    assert.equal(othersReserved("own-api"), GIB);
  });
});

test("rowMemory reads the gate's compose.gate.yml first and falls back to compose.yml (SW-1396)", () => {
  const ws = workspace();
  try {
    const limit = (name, mem) =>
      `  ${name}:\n    container_name: ${name}\n    deploy:\n      resources:\n        limits:\n          memory: ${mem}\n`;
    assert.equal(rowMemory(ws, "feat-api"), 2 * GIB, "compose.yml alone");
    fs.writeFileSync(
      path.join(ws, "compose.gate.yml"),
      `services:\n${limit("feat-api", "4G")}${limit("feat-new", "1G")}`,
    );
    assert.equal(rowMemory(ws, "feat-api"), 4 * GIB, "the branch's raised limit");
    assert.equal(rowMemory(ws, "feat-new"), GIB, "a container only the gate compose has");
    fs.writeFileSync(path.join(ws, "compose.gate.yml"), `services:\n${limit("feat-new", "1G")}`);
    assert.equal(rowMemory(ws, "feat-api"), 2 * GIB, "not in compose.gate.yml: compose.yml's");
  } finally {
    clean(ws);
  }
});

test("waitForRowMemory reserves before it checks and releases before it sleeps (SW-1396)", async () => {
  const own = `own-api-${process.pid}.json`;
  await withSandboxHome(async () => {
    fs.mkdirSync(rowsDir(), { recursive: true });
    fs.writeFileSync(
      path.join(rowsDir(), "other-api.json"),
      JSON.stringify({ memory: 2 * GIB, pid: process.pid }),
    );
    const seen = { check: [], sleep: [] };
    let free = 5;
    const w = await waitForRowMemory(
      "own-api",
      2 * GIB,
      () => {
        seen.check.push(rowFiles().includes(own));
        return { free: free * GIB, total: 16 * GIB };
      },
      async () => {
        seen.sleep.push(rowFiles().includes(own));
        free = 8;
      },
    );
    assert.equal(w.short, null);
    assert.deepEqual(seen, { check: [true, true], sleep: [false] });
    assert.ok(rowFiles().includes(own), "held once there is room");
    w.release();
    assert.deepEqual(rowFiles(), ["other-api.json"]);
  });
});

test("a reservation file is per gate: othersReserved counts its container's file of another pid (SW-1396)", async () => {
  await withSandboxHome(async () => {
    fs.mkdirSync(rowsDir(), { recursive: true });
    const put = (name, pid) =>
      fs.writeFileSync(path.join(rowsDir(), name), JSON.stringify({ memory: GIB, pid }));
    put(`own-api-${process.pid}.json`, process.pid);
    // The parent is alive: another gate of the same workspace's container.
    put(`own-api-${process.ppid}.json`, process.ppid);
    assert.equal(othersReserved("own-api"), GIB);
    const w = await waitForRowMemory(
      "feat-api",
      GIB,
      () => ({ free: 16 * GIB, total: 16 * GIB }),
      async () => {},
    );
    assert.ok(rowFiles().includes(`feat-api-${process.pid}.json`));
    w.release();
  });
});

test("othersReserved removes a killed gate's file, stale or dead-pid, and keeps live, own and half-written ones (SW-1396 review)", async () => {
  await withSandboxHome(async () => {
    fs.mkdirSync(rowsDir(), { recursive: true });
    const put = (name, body) => fs.writeFileSync(path.join(rowsDir(), name), body);
    put("live-api-1.json", JSON.stringify({ memory: GIB, pid: process.pid }));
    put(`own-api-${process.pid}.json`, JSON.stringify({ memory: GIB, pid: process.pid }));
    put("dead-api-2.json", JSON.stringify({ memory: GIB, pid: 2 ** 22 }));
    put("junk-api-3.json", "{");
    put("stale-api-4.json", JSON.stringify({ memory: GIB, pid: process.pid }));
    const old = new Date(Date.now() - 4 * 60_000);
    fs.utimesSync(path.join(rowsDir(), "stale-api-4.json"), old, old);
    assert.equal(othersReserved("own-api"), GIB);
    assert.deepEqual(rowFiles().sort(), [
      "junk-api-3.json",
      "live-api-1.json",
      `own-api-${process.pid}.json`,
    ]);
  });
});

// SW-1264: the row's memory wait printed one line and then nothing for up to 10 min.
test("waitForRowMemory: says it is still waiting each minute (SW-1264)", async (t) => {
  // Real time to start: another row's file older than 3 min counts nothing.
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: Date.now() });
  const lines = [];
  let reads = 0;
  let polls = 0;
  await withSandboxHome(async () => {
    fs.mkdirSync(rowsDir(), { recursive: true });
    fs.writeFileSync(
      path.join(rowsDir(), "other-api.json"),
      JSON.stringify({ memory: 2 * GIB, pid: process.pid }),
    );
    // 5 GiB free for the first read and 9 polls, then 8: room at the 10th poll (150 s).
    const hostMemory = () => ({ free: (reads++ < 10 ? 5 : 8) * GIB, total: 16 * GIB });
    const sleep = async (ms) => {
      polls++;
      t.mock.timers.tick(ms);
    };
    const r = await withReporter({ emit: (e) => lines.push(e.msg) }, () =>
      waitForRowMemory("feat-api", 2 * GIB, hostMemory, sleep),
    );
    assert.equal(r.short, null);
  });
  assert.equal(polls, 10);
  const short =
    "5.0 GiB available, other gates' test rows hold 2.0 GiB, this row needs 2.0 GiB, under budget.free_memory 15%";
  assert.deepEqual(lines.slice(1), [
    `still waiting for memory before the test row: ${short}, 1 min so far, up to 9 min left`,
    `still waiting for memory before the test row: ${short}, 2 min so far, up to 8 min left`,
  ]);
  t.mock.timers.tick(180_000);
  assert.equal(lines.length, 3, "no line once the wait is over");
});
