// SW-1020: the fixture dev host's daemon serves only the fixture, and its CLI is a stub that logs.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { prepare, startFixtureDaemon, windowOpen } from "../scripts/manual-dev-host.mjs";
import { REVIEWS, snapshot } from "../scripts/snapshot-fixture.mjs";

const tool = (url, name) =>
  fetch(`${url}/api/tool`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, arguments: {} }),
  });

test("the fixture daemon answers status, resources and intercepts from the fixture, 501s the rest, and logs each", async (t) => {
  const d = await startFixtureDaemon("busy");
  t.after(() => d.close());
  assert.match(d.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const status = await (await tool(d.url, "status")).json();
  assert.deepEqual(status.structuredContent.statuses, snapshot("busy").statuses);
  assert.equal((await tool(d.url, "resources")).status, 200);
  assert.equal((await tool(d.url, "intercepts")).status, 200);
  for (const name of ["down", "close-out", "stop"])
    assert.equal((await tool(d.url, name)).status, 501);
  assert.equal(d.calls.length, 6);
  assert.match(d.calls.at(-1), /"name":"stop"/);
});

test("the fixture daemon streams every row in one snapshot, and still closes with it open", async (t) => {
  const d = await startFixtureDaemon("busy");
  t.after(() => d.close());
  const res = await fetch(`${d.url}/api/events/stream`);
  const { value } = await res.body.getReader().read();
  const [, name, data] = /^event: (.*)\ndata: (.*)\n\n$/.exec(Buffer.from(value).toString());
  assert.equal(name, "snapshot");
  const { statuses, infra } = snapshot("busy");
  assert.deepEqual(
    JSON.parse(data).map((e) => e.channel),
    [...statuses.map((s) => `workspace:/${s.name}`), "daemon:/"],
  );
  assert.deepEqual(JSON.parse(data).at(-1).value, infra);
});

test("prepare: temp HOME, workspaces root and VS Code dirs, a folder per row, and CLI stubs that only log", (t) => {
  // The caller's shell exports these (~/.werkmeister/env.sh); none may reach the window (SW-1020 review).
  const inherited = {
    WERKMEISTER_WORKSPACES_ROOT: "/real/features",
    WERKMEISTER_CONFIG_FILE: "/real/.werkmeister/config.yaml",
    WERKMEISTER_ROOT: "/real/werkmeister/apps/cli",
    WERKMEISTER_MCP_TOKEN: "real-token",
  };
  const saved = Object.fromEntries(Object.keys(inherited).map((k) => [k, process.env[k]]));
  Object.assign(process.env, inherited);
  t.after(() => {
    for (const [k, v] of Object.entries(saved))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  });
  const run = prepare("quiet", "http://127.0.0.1:1");
  t.after(() => rmSync(run.root, { recursive: true, force: true }));
  assert.ok(run.root.startsWith(tmpdir()), run.root);
  for (const k of ["HOME", "WERKMEISTER_WORKSPACES_ROOT", "WERKMEISTER_BIN"])
    assert.ok(run.env[k].startsWith(run.root), `${k} is under the temp folder`);
  assert.equal(run.env.WERKMEISTER_HOST, "http://127.0.0.1:1");
  assert.equal(run.env.WERKMEISTER_FIXTURE, "1");
  for (const k of ["WERKMEISTER_CONFIG_FILE", "WERKMEISTER_ROOT", "WERKMEISTER_MCP_TOKEN"])
    assert.equal(run.env[k], undefined, `${k} is not inherited`);
  assert.deepEqual(
    readdirSync(run.env.WERKMEISTER_WORKSPACES_ROOT).sort(),
    snapshot("quiet")
      .statuses.map((w) => w.name)
      .sort(),
  );
  execFileSync(run.env.WERKMEISTER_BIN, ["feature", "down", "sw-101-login"]);
  // SW-496: a harness stub stays open in a terminal only; without one it must end, or a headless call hangs.
  execFileSync(join(run.dirs.bin, "claude"), ["--continue"], { input: "", timeout: 10_000 });
  assert.equal(
    readFileSync(run.log, "utf8"),
    "werkmeister feature down sw-101-login\nclaude --continue\n",
  );
});

test("the fixture outlives a reload: its window counts as open until the renderer is gone", async (t) => {
  const root = join(tmpdir(), `w9r-window-${process.pid}`);
  assert.equal(windowOpen(root), false);
  const renderer = spawn(process.execPath, [
    "-e",
    "console.log(1); setInterval(() => {}, 1000)",
    "--",
    "type=renderer",
    `--user-data-dir=${root}/user-data`,
  ]);
  t.after(() => renderer.kill());
  await once(renderer.stdout, "data");
  assert.equal(windowOpen(root), true);
  renderer.kill();
  await once(renderer, "exit");
  assert.equal(windowOpen(root), false);
});

test("prepare: a row with a branch to review has its repos on disk", (t) => {
  const run = prepare("busy", "http://127.0.0.1:1");
  t.after(() => rmSync(run.root, { recursive: true, force: true }));
  for (const name of ["sw-201-checkout-flow-rewrite", "sw-203-billing"])
    for (const repo of REVIEWS[name])
      assert.ok(existsSync(join(run.dirs.workspaces, name, "code", repo, ".git")), repo);
});

// SW-1522: the view reads stage outputs from the workspace folder, not from the daemon.
test("prepare: each fixture stage output is a file in its row's folder, gates marked proposed", (t) => {
  const run = prepare("busy", "http://127.0.0.1:1");
  t.after(() => rmSync(run.root, { recursive: true, force: true }));
  const rows = Object.entries(snapshot("busy").outputs);
  assert.ok(rows.length);
  for (const [name, outputs] of rows)
    for (const { stage, file, proposed } of outputs) {
      const path = join(run.env.WERKMEISTER_WORKSPACES_ROOT, name, "stages", stage, "output", file);
      assert.equal(
        readFileSync(path, "utf8"),
        `status: ${proposed ? "proposed" : "decided"}\n`,
        path,
      );
    }
});
