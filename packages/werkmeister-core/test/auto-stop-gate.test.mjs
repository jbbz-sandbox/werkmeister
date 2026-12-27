// SW-1603: a session that ended while its detached `pr gate` ran took the gate's containers down.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { readLastStop } from "../dist/agent_state.js";
import { idleStopFeature } from "../dist/lifecycle.js";
import { runWorkspaceAction } from "../dist/sandbox.js";
import { onFakeDocker, withSandboxHome } from "./fixtures.mjs";

const MIN = 60_000;

/** A workspace whose only session is ending, its gate's marker last beaten *age* ms ago (none if undefined). */
function ending(t, age) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "auto-stop-gate-"));
  t.after(() => fs.rmSync(ws, { recursive: true, force: true }));
  fs.mkdirSync(path.join(ws, ".werkmeister"));
  if (age !== undefined) {
    const marker = path.join(ws, ".werkmeister", "gate-running");
    fs.writeFileSync(marker, "");
    const at = (Date.now() - age) / 1000;
    fs.utimesSync(marker, at, at);
  }
  return {
    feature: "demo",
    workspaceRoot: ws,
    sessionId: "ending",
    reason: "other",
    entrypoint: "cli",
  };
}

test("idleStopFeature: no gate running, the session's end stops the feature", (t) => {
  assert.equal(idleStopFeature(ending(t)), "demo");
});

test("idleStopFeature: a running gate keeps its containers when the session ends (SW-1603)", (t) => {
  assert.equal(idleStopFeature(ending(t, 0)), null);
  assert.equal(idleStopFeature(ending(t, 2 * MIN)), null, "a late beat");
});

test("idleStopFeature: the marker of a gate that was killed does not hold the stop (SW-1603)", (t) => {
  assert.equal(idleStopFeature(ending(t, 4 * MIN)), "demo");
});

test("Stop on a card names itself in the stop record (SW-1603)", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "card-stop-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ws = path.join(root, "ws");
  fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
  fs.writeFileSync(path.join(ws, ".env"), "FEATURE=feat\n");
  const config = `paths:\n  workspaces_root: ${root}\n`;
  const stopped = await withSandboxHome(
    () => onFakeDocker(ws, () => runWorkspaceAction("ws", "stop")),
    { config },
  );
  assert.deepEqual(stopped, ["feat-api"]);
  assert.equal(readLastStop(ws)?.why, "Stop on its card");
});
