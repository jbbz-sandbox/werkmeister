// SW-1226: a SIGKILLed `workspace serve --dashboard` runs no teardown, so its watchdog does: once the
// serve pid is gone it removes the run's containers, then its network, then the seeded HOME.
// Real processes and real time: the watchdog is its own process, which faked timers can't reach.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { dashboardWatchdogArgs } from "../dist/dashboard_seed.js";

const exited = (child) => new Promise((resolve) => child.once("exit", resolve));

test("the watchdog leaves a live serve alone, and tears down within seconds of a SIGKILL", async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dashboard-watchdog-")));
  // Killed in finally too: a failed assertion must not leave a watchdog that outlives the stub docker.
  const kids = [];
  try {
    const bin = path.join(tmp, "bin");
    const log = path.join(tmp, "docker.log");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "docker"), `#!/bin/sh\necho "$*" >> "${log}"\n`, {
      mode: 0o755,
    });
    const home = path.join(tmp, "home");
    fs.mkdirSync(path.join(home, ".werkmeister"), { recursive: true });

    const serve = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore",
    });
    kids.push(serve);
    const name = `werkmeister-seeded-dashboard-${serve.pid}-5000`;
    const watchdog = spawn(process.execPath, dashboardWatchdogArgs(serve.pid, home, name), {
      // The stub alone on PATH: no fallback to a real docker.
      env: { ...process.env, PATH: bin },
      stdio: "ignore",
    });
    kids.push(watchdog);
    const watchdogDone = exited(watchdog);

    await new Promise((r) => setTimeout(r, 2500)); // two polls
    assert.ok(!fs.existsSync(log), "nothing is torn down while serve lives");
    assert.ok(fs.existsSync(home));

    const killedAt = Date.now();
    const serveDone = exited(serve);
    serve.kill("SIGKILL");
    await serveDone;
    const deadline = Date.now() + 10_000;
    while (fs.existsSync(home) && Date.now() < deadline)
      await new Promise((r) => setTimeout(r, 100));
    assert.ok(!fs.existsSync(home), "the seeded HOME is removed");
    assert.ok(Date.now() - killedAt < 5000, `torn down in ${Date.now() - killedAt} ms`);
    assert.ok(!path.relative(tmp, home).startsWith(".."), "the removed HOME was the test's own");
    assert.deepEqual(fs.readFileSync(log, "utf8").trim().split("\n"), [
      `rm -f ${name}-app ${name}-fwd ${name}-seed`,
      `network rm ${name}`,
    ]);
    watchdog.kill();
    await watchdogDone;
  } finally {
    for (const k of kids) k.kill("SIGKILL");
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
