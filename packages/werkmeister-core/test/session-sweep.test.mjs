// SW-1042: readSessions is a pure read; the status path (getWorkspaceStatuses) is what deletes a
// crashed session's file, through sweepStaleSessions. Idle records and asks survive the sweep.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "session-sweep-home-"));
const root = path.join(home, "features");
process.env.HOME = home;
process.env.WERKMEISTER_CONFIG_FILE = path.join(home, "w9r", "config.yaml");
process.env.WERKMEISTER_WORKSPACES_ROOT = root;
process.env.WERKMEISTER_DOCKER_BIN = "/nonexistent/docker";

const { readSessions, STALE_SESSION_MS, sweepStaleSessions } = await import(
  "../dist/agent_state.js"
);
const { getWorkspaceStatuses } = await import("../dist/sandbox.js");

function seed(name) {
  const dir = path.join(root, name);
  const sessions = path.join(dir, ".werkmeister", "sessions");
  fs.mkdirSync(sessions, { recursive: true });
  fs.writeFileSync(path.join(dir, ".werkmeister", "workspace.yml"), "autonomous: false\n");
  const old = new Date(Date.now() - STALE_SESSION_MS - 60_000).toISOString();
  const ask = { kind: "permission", what: "Bash", at: old, source: "session" };
  const records = {
    dead: { status: "busy", at: old, last: old },
    idle: { status: "idle", at: old, last: old },
    asking: { status: "busy", at: old, last: old, ask },
  };
  for (const [id, r] of Object.entries(records))
    fs.writeFileSync(path.join(sessions, `${id}.json`), JSON.stringify(r));
  return { dir, file: (id) => path.join(sessions, `${id}.json`) };
}

test("readSessions leaves a crashed record out but does not delete its file", () => {
  const { dir, file } = seed("read-only");
  assert.deepEqual(Object.keys(readSessions(dir)).sort(), ["asking", "idle"]);
  assert.equal(fs.existsSync(file("dead")), true);
});

test("getWorkspaceStatuses sweeps the crashed record's file", async () => {
  const { file } = seed("status-sweeps");
  await getWorkspaceStatuses();
  assert.equal(fs.existsSync(file("dead")), false);
  assert.equal(fs.existsSync(file("idle")), true);
});

test("an idle record and an ask survive the sweep", () => {
  const { dir, file } = seed("survivors");
  sweepStaleSessions(dir);
  assert.equal(fs.existsSync(file("dead")), false);
  assert.equal(fs.existsSync(file("idle")), true);
  assert.equal(fs.existsSync(file("asking")), true);
});
