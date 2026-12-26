// SW-1551: the drift check's default repo plugin folder is the checkout's own plugins/werkmeister.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const { pluginDriftWarnings } = await import("../dist/plugin_check.js");
const { runSetup } = await import("../dist/machine_setup.js");

/** Runs *fn* under a temp HOME with Claude plugin state: one install whose `status` skill is stale, or none. */
function withClaude({ installed }, fn) {
  return withSandboxHome(async () => {
    const dir = path.join(process.env.HOME, ".claude", "plugins");
    const installPath = path.join(dir, "install");
    fs.mkdirSync(path.join(installPath, "skills", "status"), { recursive: true });
    fs.writeFileSync(path.join(installPath, "skills", "status", "SKILL.md"), "old\n");
    const plugins = installed
      ? { "werkmeister@werkmeister": [{ version: "0.0.1", installPath }] }
      : {};
    fs.writeFileSync(path.join(dir, "known_marketplaces.json"), '{"werkmeister":{}}');
    fs.writeFileSync(path.join(dir, "installed_plugins.json"), JSON.stringify({ plugins }));
    const dirs = process.env.CLAUDE_CODE_PLUGIN_DIRS;
    delete process.env.CLAUDE_CODE_PLUGIN_DIRS;
    try {
      return await fn();
    } finally {
      if (dirs !== undefined) process.env.CLAUDE_CODE_PLUGIN_DIRS = dirs;
    }
  });
}

test("by default a stale installed plugin is reported against the checkout's skills", () =>
  withClaude({ installed: true }, () => {
    assert.match(
      pluginDriftWarnings()[0] ?? "no warning",
      /missing skills: .*install-check.*stale skills: status/,
    );
  }));

test("by default a missing plugin is reported", () =>
  withClaude({ installed: false }, () => {
    assert.match(pluginDriftWarnings()[0] ?? "no warning", /^werkmeister plugin is not installed/);
  }));

test("machine setup --check reports the stale plugin with its own default", () =>
  withClaude({ installed: true }, async () => {
    const steps = await runSetup({
      checkOnly: true,
      reposRoot: process.env.HOME,
      runner: (cmd) => (cmd[0] === "claude" ? [0, ""] : [127, "not found"]),
      hostnames: [],
      pathDirs: {},
    });
    const step = steps.find((s) => s.label === "plugin werkmeister");
    assert.match(step.detail, /stale skills: status/);
    assert.equal(step.ok, false);
  }));

test("a plugin loaded from CLAUDE_CODE_PLUGIN_DIRS is not reported as missing", () =>
  withClaude({ installed: false }, () => {
    const dev = path.resolve(import.meta.dirname, "../../../plugins/werkmeister");
    fs.writeFileSync(
      path.join(process.env.HOME, ".claude", "settings.json"),
      JSON.stringify({ env: { CLAUDE_CODE_PLUGIN_DIRS: dev } }),
    );
    assert.deepEqual(pluginDriftWarnings(), []);
  }));
