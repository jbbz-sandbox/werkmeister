// SW-1290: a fixture with a fake Docker Engine gives its feature a slot and running containers,
// so `feature pause` gets past "Nothing to pause" to its hooks check; and the --workspace
// refusal for `harness` names the way that works.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { docker } from "../dist/docker.js";
import { startFakeEngine, writeFakes } from "../dist/fixture_fakes.js";
import { FIXTURE_FEATURE, fixturePreset, seedFixture } from "../dist/fixture_workspace.js";
import { pause } from "../dist/lifecycle.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { useDockerEngine } from "./fixtures.mjs";

useDockerEngine();

const HINT = "workspace init --harness <h>";

test("--workspace harness is refused naming workspace init --harness; other keys get no hint", () => {
  assert.throws(
    () => fixturePreset({ workspace: { harness: "opencode" } }),
    (e) =>
      e.message.startsWith("--workspace may not set harness: only ") && e.message.includes(HINT),
  );
  assert.throws(
    () => fixturePreset({ workspace: { feature: "x" } }),
    (e) =>
      e.message.startsWith("--workspace may not set feature: only ") && !e.message.includes(HINT),
  );
});

/** A seeded fixture with a fake Engine, its env applied and cwd in the workspace, for *fn*. */
async function withEngineFixture(engine, fn, workspace = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fx-engine-")));
  const prev = { ...process.env };
  const cwd = process.cwd();
  try {
    const fx = seedFixture(root, { engine: engine.url, workspace });
    Object.assign(process.env, fx.env);
    // What workspaceForFeature reads to tie the feature to this folder, as init writes them.
    fs.writeFileSync(path.join(fx.workspace, "compose.yml"), "services: {}\n");
    fs.writeFileSync(path.join(fx.workspace, ".env"), `FEATURE=${FIXTURE_FEATURE}\n`);
    process.chdir(fx.workspace);
    // Each case starts from running, through the fake's unpause, whatever the last case left.
    await docker().getContainer("demo-lib").unpause();
    return await fn(fx);
  } finally {
    process.chdir(cwd);
    for (const k of Object.keys(process.env)) if (!(k in prev)) delete process.env[k];
    Object.assign(process.env, prev);
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("the fake Engine filters by label, pauses and 404s the rest; pause reaches its hooks check on claude and opencode", async () => {
  // One Engine for both cases, started here and not in a file hook: docker() keeps its first client,
  // whose kept-alive socket to a closed Engine fails EPIPE even when a new one binds the same path;
  // and a file-level before() is skipped under --test-name-pattern while after() still runs (CI).
  const sockDir = fs.mkdtempSync(path.join(os.tmpdir(), "fx-engine-sock-"));
  const bin = path.join(sockDir, "bin");
  writeFakes(bin, { running: ["demo-lib"] });
  const engine = await startFakeEngine(path.join(sockDir, "e.sock"), FIXTURE_FEATURE, bin);
  try {
    await withEngineFixture(engine, async (fx) => {
      assert.equal(process.env.DOCKER_HOST, engine.url);
      const names = async (label) =>
        (await docker().listContainers({ all: true, filters: { label } })).map((c) => c.Names[0]);
      assert.deepEqual(await names(["com.werkmeister.feature"]), ["/demo-lib"]);
      assert.deepEqual(await names(["com.docker.compose.project=werkmeister-demo"]), ["/demo-lib"]);
      assert.deepEqual(await names(["com.docker.compose.project=sandbox-demo"]), []);
      await assert.rejects(docker().getContainer("demo-lib").start(), /404|unhandled/);

      const result = await withReporter(collectingReporter(), () => pause(FIXTURE_FEATURE));
      assert.deepEqual(result, { feature: "demo", slot: 1, containers: ["demo-lib"] });
      assert.ok(fs.existsSync(path.join(fx.workspace, ".werkmeister", "paused.json")));
      // claude has hooks, so the check ran and wrote the agent-state hooks.
      assert.ok(
        fs.existsSync(path.join(fx.workspace, ".claude", "settings.json")),
        "no hooks written",
      );
      assert.ok(engine.calls.some((c) => /^POST \S*\/containers\/demo-lib\/pause$/.test(c)));
      const [state] = (await docker().listContainers({ all: true })).map((c) => c.State);
      assert.equal(state, "paused");
    });

    await withEngineFixture(
      engine,
      async (fx) => {
        const config = path.join(fx.workspace, "opencode.json");
        fs.writeFileSync(config, '{"sentinel":1}\n');
        const seen = engine.calls.length;
        const result = await withReporter(collectingReporter(), () => pause(FIXTURE_FEATURE));
        assert.equal(result.slot, 1);
        // The path ran (paused, containers frozen), and the no-hooks branch left opencode alone.
        assert.ok(engine.calls.slice(seen).some((c) => c.endsWith("/containers/demo-lib/pause")));
        assert.equal(fs.readFileSync(config, "utf8"), '{"sentinel":1}\n');
        assert.ok(!fs.existsSync(path.join(fx.workspace, ".claude", "settings.json")));
      },
      { harness: "opencode" },
    );
  } finally {
    await engine.close();
    fs.rmSync(sockDir, { recursive: true, force: true });
  }
});
