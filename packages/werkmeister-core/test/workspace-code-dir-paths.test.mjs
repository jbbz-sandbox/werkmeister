// Paths built from a repo name go through repoDir, so a workspace with a code/ folder gets code/<repo>.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { withComposeMounts, wrappedTestCommand } from "../dist/archetypes.js";
import { generateFeatureCompose, onDemandServices } from "../dist/generate.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

/** A bare workspace dir holding repo `app`, under code/ when *codeDir*. */
function withWs(codeDir, fn) {
  const ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "code-dir-paths-")));
  fs.mkdirSync(path.join(ws, codeDir ? "code/app" : "app"), { recursive: true });
  return Promise.resolve(fn(ws)).finally(() => fs.rmSync(ws, { recursive: true, force: true }));
}

const SERVICES = { api: { repo: "app", path: "svc", internal_port: 3000, port_offset: 1 } };

test("generate marks a code/ repo's service as on-demand when it is not running", () =>
  withWs(true, (ws) => {
    assert.deepEqual(onDemandServices(SERVICES, [], ws), ["api"]);
  }));

test("compose host mounts point into code/", () =>
  withWs(true, (ws) =>
    withSandboxHome(async () => {
      const cfg = {
        services: {
          api: { ...SERVICES.api, extra_volumes: ["${REPO}/.git:/app/.git:ro"] },
        },
        ports: {},
      };
      const out = generateFeatureCompose("demo", 1, ["api"], cfg, ws);
      const text = fs.readFileSync(out, "utf8");
      const repo = path.join(ws, "code", "app");
      assert.ok(text.includes(`${repo}:/app`), text);
      assert.ok(text.includes(`${repo}/.git:/app/.git:ro`), text);
      assert.ok(!text.includes(`${ws}/app`), text);
    }),
  ));

test("wrappedTestCommand resolves the repo under code/", () =>
  withWs(true, (ws) => {
    const home = path.join(ws, ".werkmeister", "bin", "with-temp-home");
    const cmd = wrappedTestCommand(home, "npm test", undefined, "app", ws);
    assert.ok(cmd.includes(`--cwd ${path.join(ws, "code", "app")} `), cmd);
  }));

test("wrappedTestCommand keeps <ws>/<repo> in an old workspace", () =>
  withWs(false, (ws) => {
    const home = path.join(ws, ".werkmeister", "bin", "with-temp-home");
    const cmd = wrappedTestCommand(home, "npm test", undefined, "app", ws);
    assert.ok(cmd.includes(`--cwd ${path.join(ws, "app")} `), cmd);
  }));

test("ownWorktree finds a PR file's worktree under code/", () =>
  withWs(true, (ws) =>
    withSandboxHome(async () => {
      const { ownWorktree } = await import("../dist/pr_state.js");
      const gitdir = path.join(os.homedir(), "workspace", "app", ".git", "worktrees", "app");
      fs.mkdirSync(gitdir, { recursive: true });
      fs.writeFileSync(path.join(ws, "code", "app", ".git"), `gitdir: ${gitdir}\n`);
      assert.equal(ownWorktree(ws, "app").dir, path.join(ws, "code", "app"));
      assert.equal(ownWorktree(ws, "../app").why, "not a folder name");
    }),
  ));

test("a service with no repo expands ${REPO} to the workspace, not <ws>/code", () =>
  withWs(true, (ws) => {
    const registry = { tool: { image: "x", extra_volumes: ["${REPO}/data:/data"] } };
    const out = withComposeMounts(registry, ws, {});
    assert.deepEqual(out.tool.extra_volumes, [`${ws}/data:/data`]);
  }));
