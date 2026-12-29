// #97: a forwarder created while the host kubeconfig was missing gets a
// Docker-made directory bind-mounted in its place. Force-recreating re-mounts
// that same directory, so the repair must rewrite the kubeconfig first.

import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { ensurePortForwardsHealthy } from "../dist/k8s.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { pinWerkmeisterRoot } from "./fixtures.mjs";

pinWerkmeisterRoot();

const VARS = [
  "WERKMEISTER_CONFIG_FILE",
  "WERKMEISTER_SERVICES_YAML",
  "WERKMEISTER_ROOT",
  "PATH",
  "DOCKER_HOST",
  "WERKMEISTER_TIMEOUT_SCALE",
  "WERKMEISTER_TEMP_HOME",
  "WERKMEISTER_FIXTURE",
  "WERKMEISTER_BRANCH_CLI",
];
const SAVED = Object.fromEntries(VARS.map((v) => [v, process.env[v]]));

let home, kubeconfig, upLog;

function stub(bin, dir, script) {
  const p = path.join(dir, bin);
  writeFileSync(p, `#!/bin/sh\n${script}\n`);
  chmodSync(p, 0o755);
}

beforeEach(async () => {
  // Under with-temp-home or a fixture, hostSessionSkipReason() returns "healthy" before the repair runs (SW-1291).
  delete process.env.WERKMEISTER_TEMP_HOME;
  delete process.env.WERKMEISTER_FIXTURE;
  home = await mkdtemp(path.join(tmpdir(), "sandbox-k8s-repair-"));
  process.env.WERKMEISTER_CONFIG_FILE = path.join(home, "config.yaml");
  writeFileSync(
    path.join(home, "services.yaml"),
    "services: {}\ninfrastructure:\n  redis:\n    k8s_forward_port: 9050\n    internal_port: 6379\n",
  );
  process.env.WERKMEISTER_SERVICES_YAML = path.join(home, "services.yaml");
  process.env.WERKMEISTER_ROOT = path.resolve(import.meta.dirname, "..", "..", "..", "apps", "cli");

  kubeconfig = path.join(home, "infra", "k8s-port-forward", "kubeconfig");
  mkdirSync(kubeconfig, { recursive: true });
  upLog = path.join(home, "up.log");

  const bin = path.join(home, "bin");
  mkdirSync(bin);
  // The health read goes to the Engine API (SW-59): a dead socket reads as
  // "not healthy", the state each test starts from, without the real daemon.
  process.env.DOCKER_HOST = `unix://${path.join(home, "no-daemon.sock")}`;
  stub(
    "docker",
    bin,
    `
case "$*" in
  *" up "*) [ -f "${kubeconfig}" ] && echo file > "${upLog}" || echo notfile > "${upLog}" ;;
esac`,
  );
  process.env.PATH = `${bin}:${SAVED.PATH}`;
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  for (const v of VARS) {
    if (SAVED[v] === undefined) delete process.env[v];
    else process.env[v] = SAVED[v];
  }
});

test("replaces a directory kubeconfig with a real file before recreating", async () => {
  stub(
    "kubectl",
    path.join(home, "bin"),
    `
case "$*" in
  *"config view"*) printf 'clusters:\\n- cluster:\\n    server: https://127.0.0.1:26443\\n' ;;
  *current-context*) echo orbstack ;;
esac`,
  );

  assert.equal(await ensurePortForwardsHealthy(), "restarted");
  assert.ok(statSync(kubeconfig).isFile());
  assert.match(readFileSync(kubeconfig, "utf8"), /server: https:\/\/host\.docker\.internal:26443/);
  assert.equal(
    readFileSync(upLog, "utf8").trim(),
    "file",
    "kubeconfig was a file when compose up ran",
  );
  // SW-1579: a repo turned back on since the last `connect` has no row in the old table.
  const table = path.join(home, "infra", "k8s-port-forward", "forwards");
  assert.match(readFileSync(table, "utf8"), /redis/);
});

test("starts nothing and exits early when no repo that is on declares a forward (SW-1579)", async () => {
  writeFileSync(path.join(home, "services.yaml"), "services: {}\n");
  stub("kubectl", path.join(home, "bin"), `echo "$*" >> "${path.join(home, "kubectl.log")}"`);

  const reporter = collectingReporter();
  assert.equal(await withReporter(reporter, async () => ensurePortForwardsHealthy()), "failed");
  assert.match(reporter.text(), /not started: no repo that is on declares a k8s forward/);
  assert.throws(() => statSync(upLog), /ENOENT/, "compose up never ran");
  assert.throws(() => statSync(path.join(home, "kubectl.log")), /ENOENT/, "kubectl never ran");
});

test("under branch-cli it writes and restarts nothing, and names the command that does (SW-1654)", async () => {
  process.env.WERKMEISTER_BRANCH_CLI = "1";
  // A cluster that answers, so only the branch-cli check stops the restart.
  stub("kubectl", path.join(home, "bin"), `echo "$*" >> "${path.join(home, "kubectl.log")}"`);

  const reporter = collectingReporter();
  assert.equal(await withReporter(reporter, async () => ensurePortForwardsHealthy()), "failed");
  assert.match(reporter.text(), /werkmeister infra connect --k8s/);
  assert.ok(statSync(kubeconfig).isDirectory(), "kubeconfig left as it was");
  assert.throws(() => statSync(upLog), /ENOENT/, "compose up never ran");
  assert.throws(() => statSync(path.join(home, "kubectl.log")), /ENOENT/, "kubectl never ran");
});

test("fails without recreating when the kubeconfig can't be regenerated", async () => {
  stub("kubectl", path.join(home, "bin"), "echo 'no context' >&2; exit 1");

  const reporter = collectingReporter();
  assert.equal(await withReporter(reporter, async () => ensurePortForwardsHealthy()), "failed");
  assert.match(reporter.text(), /Not restarting k8s-forwards without a kubeconfig file/);
  assert.throws(() => statSync(upLog), /ENOENT/, "compose up never ran");
});

test("skips the forwarder when the cluster doesn't answer (SW-28)", async () => {
  stub(
    "kubectl",
    path.join(home, "bin"),
    `
case "$*" in
  *"config view"*) printf 'clusters:\\n- cluster:\\n    server: https://127.0.0.1:26443\\n' ;;
  *current-context*) echo orbstack ;;
  *"get --raw"*) echo 'connection refused' >&2; exit 1 ;;
esac`,
  );

  const reporter = collectingReporter();
  assert.equal(await withReporter(reporter, async () => ensurePortForwardsHealthy()), "failed");
  assert.match(reporter.text(), /No reachable k8s cluster/);
  assert.throws(() => statSync(upLog), /ENOENT/, "compose up never ran");
});

// SW-260: a loaded host can take longer than the old 10 s cap just to run
// `kubectl config view`; simulate that lag instead of loading the host (SW-214).
// At 0.05 scale the 30 s cap is 1.5 s and the old 10 s one 0.5 s, so a 0.6 s lag still tells them apart (SW-880).
test("still finds the cluster unreachable when kubectl is slow to answer (SW-260)", async () => {
  process.env.WERKMEISTER_TIMEOUT_SCALE = "0.05";
  stub(
    "kubectl",
    path.join(home, "bin"),
    `
case "$*" in
  *"config view"*) sleep 0.6; printf 'clusters:\\n- cluster:\\n    server: https://127.0.0.1:26443\\n' ;;
  *current-context*) echo orbstack ;;
  *"get --raw"*) echo 'connection refused' >&2; exit 1 ;;
esac`,
  );

  const reporter = collectingReporter();
  assert.equal(await withReporter(reporter, async () => ensurePortForwardsHealthy()), "failed");
  assert.match(reporter.text(), /No reachable k8s cluster/);
  assert.throws(() => statSync(upLog), /ENOENT/, "compose up never ran");
});
