// SW-1316: with WERKMEISTER_REPO unset, check.sh finds the checkout from config.yaml's
// paths.werkmeister_root (its apps/cli), and falls back to ~/repos/werkmeister only when that is unset.
// Run: node --test plugins/werkmeister/skills/install-check/check-root.test.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, test } from "node:test";

const CHECK = path.join(import.meta.dirname, "check.sh");
let t, home, bin;

function write(p, body, mode) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
  if (mode) fs.chmodSync(p, mode);
}

/** A clean stand-in checkout at `repo`: binaries on PATH, a fresh dist, env.sh and the plugin dir. */
function checkout(repo) {
  const cli = path.join(repo, "apps/cli");
  for (const b of ["werkmeister", "w9r"]) {
    write(path.join(cli, b), "#!/bin/sh\n", 0o755);
    fs.rmSync(path.join(bin, b), { force: true });
    fs.symlinkSync(path.join(cli, b), path.join(bin, b));
  }
  write(path.join(cli, "src/main.ts"), "");
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(path.join(cli, "src/main.ts"), old, old);
  write(path.join(cli, "dist/main.js"), "");
  write(
    path.join(repo, "plugins/werkmeister/.mcp.json"),
    JSON.stringify({ mcpServers: { werkmeister: { command: "werkmeister" } } }),
  );
  write(path.join(home, ".werkmeister/env.sh"), `export WERKMEISTER_ROOT=${cli}\n`);
  write(
    path.join(home, ".claude/settings.json"),
    JSON.stringify({ env: { CLAUDE_CODE_PLUGIN_DIRS: path.join(repo, "plugins/werkmeister") } }),
  );
  return cli;
}

beforeEach(() => {
  t = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "install-check-root-")));
  home = path.join(t, "home");
  bin = path.join(t, "bin");
  fs.mkdirSync(bin, { recursive: true });
});
afterEach(() => fs.rmSync(t, { recursive: true, force: true }));

function run(env = {}) {
  const e = { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, ...env };
  for (const k of ["WERKMEISTER_REPO", "WERKMEISTER_CONFIG_FILE", "CLAUDE_CODE_PLUGIN_DIRS"]) {
    if (!(k in env)) delete e[k];
  }
  return spawnSync("bash", [CHECK], { env: e, encoding: "utf8", cwd: t });
}

test("finds a checkout outside ~/repos from paths.werkmeister_root", () => {
  const cli = checkout(path.join(t, "elsewhere/werkmeister"));
  write(
    path.join(home, ".werkmeister/config.yaml"),
    `version: 1\npaths:\n  werkmeister_root: ${cli}\n`,
  );
  const r = run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, new RegExp(`^OK {4}werkmeister -> ${cli}/werkmeister$`, "m"));
});

test("expands a leading ~ and strips quotes in the configured value", () => {
  checkout(path.join(home, "src/werkmeister"));
  write(
    path.join(home, ".werkmeister/config.yaml"),
    `paths:\n  repos_root: /r\n  werkmeister_root: "~/src/werkmeister/apps/cli"\n`,
  );
  const r = run();
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test("reads config.yaml beside a relocated WERKMEISTER_CONFIG_FILE", () => {
  const cli = checkout(path.join(t, "elsewhere/werkmeister"));
  const cfg = path.join(t, "alt/config.yaml");
  write(cfg, `paths:\n  werkmeister_root: ${cli}\n`);
  write(
    path.join(home, ".werkmeister/config.yaml"),
    "paths:\n  werkmeister_root: /nowhere/apps/cli\n",
  );
  const r = run({ WERKMEISTER_CONFIG_FILE: cfg });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test("WERKMEISTER_REPO still wins over the config", () => {
  const cli = checkout(path.join(t, "env/werkmeister"));
  write(
    path.join(home, ".werkmeister/config.yaml"),
    "paths:\n  werkmeister_root: /nowhere/apps/cli\n",
  );
  const r = run({ WERKMEISTER_REPO: path.dirname(path.dirname(cli)) });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test("no werkmeister_root in the config, or no config: falls back to ~/repos/werkmeister", () => {
  for (const cfg of ["paths:\n  repos_root: /r\n", null]) {
    fs.rmSync(path.join(home, ".werkmeister"), { recursive: true, force: true });
    if (cfg) write(path.join(home, ".werkmeister/config.yaml"), cfg);
    const r = run();
    assert.equal(r.status, 2, r.stdout);
    assert.match(r.stdout, new RegExp(`repo CLI not found at ${home}/repos/werkmeister/apps/cli`));
    checkout(path.join(home, "repos/werkmeister"));
    assert.equal(run().status, 0);
    fs.rmSync(path.join(home, "repos"), { recursive: true, force: true });
  }
});
