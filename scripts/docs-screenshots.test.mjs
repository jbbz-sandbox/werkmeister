import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  dashboardEnv,
  fakeEngine,
  imageProblems,
} from "../.claude/skills/docs-screenshots/retake.mjs";

const repo = join(import.meta.dirname, "..");
const png = (width, bytes) => {
  const b = Buffer.alloc(bytes);
  b.write("\x89PNG", "latin1");
  b.writeUInt32BE(width, 16);
  return b;
};

test("a docs image is 1280px wide and under 400 KB", () => {
  assert.deepEqual(imageProblems(png(1280, 399_999)), []);
  assert.deepEqual(imageProblems(png(1080, 50_000)), ["1080px wide, not 1280px"]);
  assert.deepEqual(imageProblems(png(1280, 17_430)), ["17430 bytes: blank, or an error page"]);
  assert.deepEqual(imageProblems(png(1280, 400_000)), ["400000 bytes, not under 400000"]);
  assert.deepEqual(imageProblems(Buffer.from("<html>")), ["not a PNG"]);
});

test("the images the skill retakes pass its own rules", () => {
  for (const f of ["dashboard.png", "dashboard-form.png", "claude-code-pane.png"])
    assert.deepEqual(imageProblems(readFileSync(join(repo, "docs/images/uis", f))), [], f);
});

test("the dashboard it photographs gets nothing from this machine, and leaves its services alone", () => {
  const env = dashboardEnv("/tmp/demo", 4000);
  assert.equal(env.HOME, "/tmp/demo");
  assert.equal(env.WERKMEISTER_TEMP_HOME, "/tmp/demo");
  assert.equal(env.PATH, "/tmp/demo/no-tools");
  assert.equal(env.DOCKER_HOST, "unix:///tmp/demo/docker.sock");
  assert.deepEqual(
    Object.keys(env).filter((k) => /TOKEN|KEY|SECRET/.test(k)),
    [],
  );
});

test("the stand-in Docker engine lists only the demo's proxy, and starts nothing", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "shots-"));
  const socketPath = join(dir, "docker.sock");
  const engine = await fakeEngine(socketPath);
  t.after(() => {
    engine.closeAllConnections();
    engine.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const ask = (path) =>
    new Promise((resolve, reject) => {
      get({ socketPath, path }, async (res) => {
        const body = JSON.parse(Buffer.concat(await res.toArray()).toString());
        resolve({ status: res.statusCode, body });
      }).on("error", reject);
    });
  const project = (name) =>
    ask(
      `/containers/json?filters=${encodeURIComponent(JSON.stringify({ label: [`com.docker.compose.project=${name}`] }))}`,
    );
  assert.deepEqual(
    (await project("w9r-infra")).body.map((c) => c.Id),
    ["caddy"],
  );
  assert.deepEqual((await project("w9r-demo-12-checkout-retry")).body, []);
  assert.equal((await ask("/containers/caddy/json")).status, 404);
});

test("the skill is for contributors: the plugin ships no copy", () => {
  assert.ok(existsSync(join(repo, ".claude/skills/docs-screenshots/SKILL.md")));
  assert.ok(!existsSync(join(repo, "plugins/werkmeister/skills/docs-screenshots")));
});
