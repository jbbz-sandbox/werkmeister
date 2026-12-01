// SW-183: the lock wait must not block the event loop, or an in-process holder
// suspended at an await can never resume to release (the HTTP MCP server case).

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { sandboxHome } from "../dist/config.js";
import { sandboxLock, tryLockSync } from "../dist/locks.js";

/** Fresh HOME: locks live under ~/.werkmeister/locks. */
async function withHome(fn) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "locks-home-"));
  const prev = process.env.HOME;
  const prevConfig = process.env.WERKMEISTER_CONFIG_FILE;
  process.env.HOME = home;
  // An exported WERKMEISTER_CONFIG_FILE would move sandboxHome(), and these locks, to the real home.
  delete process.env.WERKMEISTER_CONFIG_FILE;
  try {
    if (!sandboxHome().startsWith(home))
      throw new Error(`sandboxHome ${sandboxHome()} not under ${home}`);
    return await fn(path.join(home, ".werkmeister", "locks"));
  } finally {
    process.env.HOME = prev;
    if (prevConfig !== undefined) process.env.WERKMEISTER_CONFIG_FILE = prevConfig;
    fs.rmSync(home, { recursive: true, force: true });
  }
}

function plant(dir, name, content) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${name}.lock`), content);
}

test("two in-process async holders run one after the other while the event loop keeps turning", async () => {
  await withHome(async () => {
    let ticks = 0;
    const ticker = setInterval(() => ticks++, 10);
    const order = [];
    const hold = (id) => async () =>
      sandboxLock(
        "x",
        async () => {
          order.push(`${id}:in`);
          await sleep(200);
          order.push(`${id}:out`);
          return id;
        },
        { timeout: 2 },
      );
    try {
      assert.deepEqual(await Promise.all([hold("a")(), hold("b")()]), ["a", "b"]);
    } finally {
      clearInterval(ticker);
    }
    assert.deepEqual(order, ["a:in", "a:out", "b:in", "b:out"]);
    // SW-346: a blocked loop ticks 0 times; a loaded host starves a 10ms timer, so don't count on ~40.
    assert.ok(ticks >= 3, `event loop ticked only ${ticks} times in ~400ms`);
  });
});

test("a lock held by a dead PID is stolen", async () => {
  await withHome(async (dir) => {
    const dead = spawnSync(process.execPath, ["-e", ""]).pid;
    plant(dir, "x", String(dead));
    assert.equal(await sandboxLock("x", () => "got", { timeout: 1 }), "got");
  });
});

test("a lock records this host beside the PID (SW-1363)", async () => {
  await withHome(async (dir) => {
    let content;
    tryLockSync("x", () => {
      content = fs.readFileSync(path.join(dir, "x.lock"), "utf8");
    });
    assert.equal(content, `${process.pid}\n${os.hostname()}`);
  });
});

test("another host's lock with a PID dead here is kept until its age bound, then stolen (SW-1363)", async () => {
  await withHome(async (dir) => {
    const dead = spawnSync(process.execPath, ["-e", ""]).pid;
    const lockPath = path.join(dir, "x.lock");
    plant(dir, "x", `${dead}\nsome-container`);
    assert.ok(lockPath.startsWith(os.tmpdir()), `lock ${lockPath} not under the temp HOME`);
    assert.equal(
      tryLockSync("x", () => {}),
      false,
      "a foreign live-looking lock was stolen",
    );
    assert.equal(fs.readFileSync(lockPath, "utf8"), `${dead}\nsome-container`);
    const old = new Date(Date.now() - 11 * 60 * 1000);
    fs.utimesSync(lockPath, old, old);
    assert.equal(await sandboxLock("x", () => "got", { timeout: 1 }), "got");
  });
});

test("this host's lock with a dead PID is stolen (SW-1363)", async () => {
  await withHome(async (dir) => {
    const dead = spawnSync(process.execPath, ["-e", ""]).pid;
    plant(dir, "x", `${dead}\n${os.hostname()}`);
    assert.equal(await sandboxLock("x", () => "got", { timeout: 1 }), "got");
  });
});

test("a held sandboxLock keeps its mtime fresh, so another host never ages it out (SW-1363)", async (t) => {
  await withHome(async (dir) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const lockPath = path.join(dir, "x.lock");
    await sandboxLock("x", () => {
      const old = new Date(Date.now() - 11 * 60 * 1000);
      fs.utimesSync(lockPath, old, old);
      t.mock.timers.tick(200_000);
      const age = Date.now() - fs.statSync(lockPath).mtimeMs;
      assert.ok(age < 60_000, `lock mtime is ${age}ms old while held`);
    });
  });
});

test("a corrupt lock file is stolen", async () => {
  await withHome(async (dir) => {
    plant(dir, "x", "not-a-pid");
    assert.equal(await sandboxLock("x", () => "got", { timeout: 1 }), "got");
  });
});

test("the lock is released when fn throws or its promise rejects", async () => {
  await withHome(async (dir) => {
    await assert.rejects(
      async () =>
        sandboxLock("x", () => {
          throw new Error("sync boom");
        }),
      /sync boom/,
    );
    await assert.rejects(
      async () =>
        sandboxLock("x", async () => {
          throw new Error("async boom");
        }),
      /async boom/,
    );
    assert.equal(fs.existsSync(path.join(dir, "x.lock")), false);
  });
});

test("a live holder past the timeout rejects with the recovery hint", async () => {
  await withHome(async (dir) => {
    plant(dir, "x", String(process.pid));
    await assert.rejects(
      async () => sandboxLock("x", () => "never", { timeout: 0.3 }),
      /Timed out after 0.3s waiting for lock 'x'.*safe to delete/s,
    );
  });
});

test("a contender arriving the instant the lock file appears finds it held, not corrupt (SW-1335)", async () => {
  await withHome(async (dir) => {
    const fsc = (await import("node:fs")).default;
    const { syncBuiltinESMExports } = await import("node:module");
    const lockPath = path.join(dir, "x.lock");
    const real = { openSync: fsc.openSync, linkSync: fsc.linkSync };
    let contender;
    // Whichever call creates the lock file, the contender runs right after it, before anything else.
    for (const [m, at] of [
      ["openSync", 0],
      ["linkSync", 1],
    ]) {
      fsc[m] = function (...args) {
        const out = real[m].apply(this, args);
        if (contender === undefined && args[at] === lockPath)
          contender = tryLockSync("x", () => {});
        return out;
      };
    }
    syncBuiltinESMExports();
    let held;
    try {
      tryLockSync("x", () => {
        held = fs.existsSync(lockPath);
      });
    } finally {
      Object.assign(fsc, real);
      syncBuiltinESMExports();
    }
    assert.equal(contender, false, "the contender did not get the lock");
    assert.equal(held, true, "the holder's lock was not stolen");
  });
});

test("tryLockSync skips while a live holder has the lock, runs and releases when free (SW-1335)", async () => {
  await withHome(async (dir) => {
    plant(dir, "x", String(process.pid));
    let ran = 0;
    assert.equal(
      tryLockSync("x", () => ran++),
      false,
    );
    fs.rmSync(path.join(dir, "x.lock"));
    assert.equal(
      tryLockSync("x", () => ran++),
      true,
    );
    assert.equal(ran, 1);
    assert.throws(() =>
      tryLockSync("x", () => {
        throw new Error("boom");
      }),
    );
    assert.equal(fs.existsSync(path.join(dir, "x.lock")), false);
  });
});
