// SW-1593: `pr open` said nothing would wake a terminal session when only the schedule was missing, though the
// daemon's pushed GitHub events wake it too.

import assert from "node:assert/strict";
import * as http from "node:http";
import { test } from "node:test";

import { defaultDeps } from "../dist/pr_lifecycle.js";
import { withSandboxHome } from "./fixtures.mjs";
import { clean, DIFF_API, deps, icmWorkspace, open } from "./gate-helpers.mjs";

const NEITHER =
  "pr watch: NOT scheduled; a failing check or a conflict will not wake a terminal session. Run `werkmeister pr watch --install`";

async function watchLine(installed, pushedEvents) {
  const ws = icmWorkspace();
  try {
    const d = deps([DIFF_API, [/^gh pr create/, { stdout: "https://github.com/o/app/pull/9\n" }]], {
      prWatch: () => ({
        kind: "cron",
        installed,
        current: installed,
        where: "crontab",
        logFile: "/l",
      }),
      pushedEvents,
    });
    const r = await open(ws, d);
    assert.ok(r.ok, r.lines.join("\n"));
    const lines = r.lines.filter((l) => l.startsWith("pr watch:"));
    assert.equal(lines.length, 1);
    return lines[0];
  } finally {
    clean(ws);
  }
}

test("events without the schedule: pushed events wake the session, the schedule is the missing backup", async () => {
  const line = await watchLine(false, async () => true);
  assert.doesNotMatch(line, /will not wake/);
  assert.match(line, /pushed GitHub events will wake a terminal session/);
  assert.match(line, /10-minute schedule, the backup, is not installed/);
  assert.match(line, /werkmeister pr watch --install/);
});

test("the schedule without events: the line names the schedule alone", async () => {
  const line = await watchLine(true, async () => false);
  assert.match(line, /^pr watch: scheduled \(crontab, every 10 min; log \/l\)/);
  assert.match(line, /only the schedule will wake a terminal session/);
});

test("the schedule and events: the line names both", async () => {
  const line = await watchLine(true, async () => true);
  assert.match(line, /^pr watch: scheduled \(crontab, every 10 min; log \/l\)/);
  assert.match(line, /the schedule and pushed GitHub events will wake a terminal session/);
});

test("neither: the warning is as it was, also when the check is absent", async () => {
  assert.equal(await watchLine(false, async () => false), NEITHER);
  assert.equal(await watchLine(false, undefined), NEITHER);
});

/** A server answering as the daemon's `/api/status`; WERKMEISTER_HOST points at it while *fn* runs. */
async function withDaemon(status, fn) {
  const server = http.createServer((_req, res) => res.end(JSON.stringify(status)));
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const close = () =>
    new Promise((ok) => {
      server.close(ok);
      server.closeAllConnections();
    });
  const prev = process.env.WERKMEISTER_HOST;
  process.env.WERKMEISTER_HOST = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn(close);
  } finally {
    if (server.listening) await close();
    if (prev === undefined) delete process.env.WERKMEISTER_HOST;
    else process.env.WERKMEISTER_HOST = prev;
  }
}

test("pushedEvents is what the daemon reports; a daemon that is down or too old to say counts as none", async () => {
  await withSandboxHome(async () => {
    const ask = () => defaultDeps().pushedEvents();
    assert.equal(await withDaemon({ receivingEvents: true }, ask), true);
    assert.equal(await withDaemon({ receivingEvents: false }, ask), false);
    assert.equal(await withDaemon({ pid: 1 }, ask), false);
    const down = await withDaemon({ receivingEvents: true }, (close) => close().then(ask));
    assert.equal(down, false);
  });
});
