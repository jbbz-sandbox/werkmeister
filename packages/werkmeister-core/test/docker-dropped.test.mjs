// SW-1606: the Docker daemon dropped under a gate row or `feature up`, and the row read as a lint or test
// failure, the start as a bare "docker compose failed (exit 1)". Docker is stubbed: no real daemon is touched.

import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { composeUpServiceAsync } from "../dist/compose.js";
import { formatGate } from "../dist/pr_lifecycle.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { TEMP_HOME_SCRIPT } from "../dist/temp_home.js";
import { withSandboxHome } from "./fixtures.mjs";
import { clean, DIFF_API, deps, gate, icmWorkspace, REGISTRY } from "./gate-helpers.mjs";

const NO_SOCKET =
  "failed to connect to the docker API at unix:///x/docker.sock; check if the path is correct and if the daemon is running: dial unix /x/docker.sock: connect: no such file or directory";
const EOF_ERROR = "Error response from daemon: handle request: read response: unexpected EOF";
const CONNECT_ERROR =
  'error during connect: Get "http://%2Fx%2Fdocker.sock/v1.51/exec/4/json": EOF';

/** A gate with a lint and a test row over api, whose docker calls answer from *table* first. */
async function gateWith(table, over = {}) {
  const ws = icmWorkspace();
  try {
    const d = deps([], {
      repos: { app: { ...REGISTRY.repos.app, lint: "pnpm lint" } },
      ...over,
    });
    const run = d.run;
    d.run = async (bin, args, ...rest) => {
      const real = await run(bin, args, ...rest);
      const line = d.calls.at(-1);
      const hit = [...table, DIFF_API].find(([re]) => re.test(line));
      return hit ? { stdout: "", stderr: "", code: 0, ...hit[1] } : real;
    };
    const g = await gate(ws, d);
    const row = (name) => g.checks.find((c) => c.name === name);
    return { g, out: formatGate("app", g).join("\n"), row };
  } finally {
    clean(ws);
  }
}
const LINT = /^docker exec feat-api sh -c pnpm lint/;
const TEST = /^docker exec feat-api sh -c npm test -w api/;
const DOWN = [
  [/^docker info/, { code: 1, stderr: NO_SOCKET }],
  [/^docker inspect/, { code: 1, stderr: NO_SOCKET }],
];

test("gate: rows that fail while Docker is unreachable name Docker and ask for a rerun (SW-1606)", async () => {
  // The exec's own output names nothing, as in the reported runs (exit 255).
  const { g, out, row } = await gateWith([
    [LINT, { code: 255, stdout: "checking\n" }],
    [TEST, { code: 255, stdout: "ok 1 - a\n" }],
    ...DOWN,
  ]);
  for (const name of ["lint", "test api"]) {
    assert.match(
      row(name).detail,
      /Docker is unreachable: failed to connect to the docker API/,
      out,
    );
    assert.match(row(name).detail, /The change didn't fail: .*`docker info`.*rerun/, out);
    assert.equal(row(name).retry, true, name);
  }
  assert.equal(g.retry, true, out);
  assert.match(out, /^app: gate retry later \(Docker dropped\)/);
});

test("gate: a row cut off by a Docker that is already back names Docker too (SW-1606)", async () => {
  for (const stderr of [
    "Error response from daemon: No such exec instance: 486fe4965bac",
    EOF_ERROR,
    CONNECT_ERROR,
  ]) {
    const { g, out, row } = await gateWith([[TEST, { code: 1, stdout: "ok 1 - a\n", stderr }]]);
    assert.ok(row("test api").detail.includes(`Docker dropped this row's command: ${stderr}`), out);
    assert.equal(row("test api").retry, true, out);
    assert.equal(g.retry, true, out);
  }
});

test("gate: rows left unrun by a Docker drop blame Docker, not capacity (SW-1606)", async () => {
  const { g, out, row } = await gateWith([
    [/^docker exec feat-api sh -c npx changeset status/, { code: 1, stderr: EOF_ERROR }],
  ]);
  assert.equal(row("release").retry, true, out);
  // Other rows are named `tests` too; the unrun one is last.
  assert.deepEqual(g.checks.at(-1), {
    name: "tests",
    ok: false,
    detail: "not run: Docker dropped (see the row above)",
    retry: true,
  });
});

test("gate: an endpoint a Docker drop took down is a rerun; one down on its own is red (SW-1606)", async () => {
  const probe = async () => ({ ok: false, detail: "ECONNREFUSED" });
  const cut = [TEST, { code: 1, stderr: EOF_ERROR }];
  const during = await gateWith([cut], { probe });
  const after = await gateWith([[/^docker info/, { code: 1, stderr: NO_SOCKET }]], { probe });
  for (const { g, out, row } of [during, after]) {
    assert.match(row("baseline api").detail, /ECONNREFUSED\nDocker dropped during this gate\./);
    assert.equal(g.retry, true, out);
  }
  const alone = await gateWith([], { probe });
  assert.doesNotMatch(alone.row("baseline api").detail, /Docker/);
  assert.equal(alone.g.retry, undefined, alone.out);
});

test("gate: a row killed as Docker went down is Docker's, not out of memory (SW-1606)", async () => {
  const { g, out, row } = await gateWith([[TEST, { code: 137 }], ...DOWN]);
  assert.match(row("test api").detail, /Docker is unreachable/);
  assert.doesNotMatch(row("test api").detail, /out of memory/);
  assert.equal(g.retry, true, out);
});

test("gate: a start that fails while Docker is unreachable is Docker's, not the change's (SW-1606)", async () => {
  const startService = async () => {
    throw Object.assign(new Error("Failed to start api"), { code: "COMPOSE_UP_FAILED" });
  };
  const noContainer = [/^docker ps/, { stdout: "" }];
  const down = await gateWith([noContainer, ...DOWN], { startService });
  assert.match(
    down.row("start api").detail,
    /Failed to start api\nDocker is unreachable: /,
    down.out,
  );
  assert.equal(down.g.retry, true, down.out);
  const up = await gateWith([noContainer], { startService });
  assert.equal(up.row("start api").detail, "Failed to start api");
  assert.equal(up.g.retry, undefined, up.out);
});

test("gate: a real failure with Docker healthy stays red, even when its command ends on a daemon error (SW-1606)", async () => {
  // As with-temp-home ends every failed row.
  const end = "with-temp-home: exit 1; Docker VM load 1.4 0.8 0.5 on 4 cores\n";
  const { g, out, row } = await gateWith([
    [LINT, { code: 1, stderr: `${NO_SOCKET}\n${end}` }],
    [TEST, { code: 1, stderr: `${EOF_ERROR}\n${end}` }],
  ]);
  assert.match(TEMP_HOME_SCRIPT, /echo "with-temp-home: exit \$status/);
  for (const name of ["lint", "test api"]) {
    assert.doesNotMatch(row(name).detail, /Docker (is unreachable|dropped)/, out);
    assert.equal(row(name).retry, undefined, name);
  }
  assert.equal(g.retry, undefined, out);
  assert.match(out, /^app: gate FAILED/);
});

/** What a failed `up` prints when `docker compose` ends with *stderr*; `docker` is a stub. */
async function composeSays(stderr) {
  const dir = mkdtempSync(path.join(tmpdir(), "docker-dropped-"));
  const file = path.join(dir, "compose.yml");
  writeFileSync(file, "services: {}\n");
  writeFileSync(path.join(dir, "err"), `${stderr}\n`);
  writeFileSync(
    path.join(dir, "docker"),
    `#!/bin/sh\ncase "$*" in compose*" up "*) cat "${dir}/err" >&2; exit 1;; esac\n`,
  );
  chmodSync(path.join(dir, "docker"), 0o755);
  const saved = process.env.PATH;
  const reporter = collectingReporter();
  try {
    await withSandboxHome(async () => {
      process.env.PATH = `${dir}:${saved}`;
      const ok = await withReporter(reporter, () => composeUpServiceAsync("feat", "api", file));
      assert.equal(ok, false);
    });
    return reporter.text();
  } finally {
    process.env.PATH = saved;
    rmSync(dir, { recursive: true, force: true });
  }
}

test("compose: a daemon that dropped is named as the cause, with what to do next (SW-1606)", async () => {
  const progress = " Container feat-install Starting\n Container feat-install Waiting\n";
  // Older compose puts what it was doing before the error.
  const prefixed =
    "unable to get image 'a:1': Cannot connect to the Docker daemon at unix:///x/docker.sock. Is the docker daemon running?";
  for (const stderr of [EOF_ERROR, NO_SOCKET, CONNECT_ERROR, prefixed]) {
    const text = await composeSays(progress + stderr);
    assert.match(
      text,
      /docker compose failed \(exit 1\): Docker dropped or can't be reached\. Wait until `docker info` answers, then run the same command again/,
    );
    assert.ok(text.includes(stderr), "the daemon's own error still shows");
  }
});

test("compose: any other failure doesn't blame Docker (SW-1606)", async () => {
  for (const stderr of [
    "Error response from daemon: driver failed programming external connectivity: port is already allocated",
    "dependency failed to start: container feat-install exited (1)",
    "failed to copy: httpReadSeeker: failed open: unexpected EOF",
  ]) {
    const text = await composeSays(stderr);
    assert.match(text, /docker compose failed \(exit 1\)/);
    assert.doesNotMatch(text, /Docker dropped/);
  }
});
