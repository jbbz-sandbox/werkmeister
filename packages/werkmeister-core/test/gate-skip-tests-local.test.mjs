// SW-1437: an approved skip_tests.<svc> on a local api/web service is honoured whether its container is up or
// down: its test row and its baseline row both read "skipped: <reason>", and its test command never runs.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { dotDir } from "../dist/config.js";
import {
  API_EXEC,
  clean,
  DIFF_API,
  deps,
  failed,
  gate,
  icmWorkspace,
  prFile,
  REGISTRY,
  stubRun,
} from "./gate-helpers.mjs";

const SKIP = 'skip_release: "checked on host"\nskip_tests:\n  api: "fails on main too, SW-1436"\n';
const row = (g, name) => g.checks.find((c) => c.name === name);

/** Gate a change to the local `api` service (type api) with `docker ps` listing *running*. */
async function gateApi({ extra = SKIP, running }) {
  const ws = icmWorkspace({ files: { app: prFile({ extra }) } });
  try {
    const d = deps([]);
    const r = stubRun([[/^docker ps/, { stdout: running }], DIFF_API]);
    Object.assign(d, { run: r.run, calls: r.calls });
    return { g: await gate(ws, d), calls: d.calls, started: d.started };
  } finally {
    clean(ws);
  }
}

test("skip_tests on a local api service with its container up: test and baseline rows skipped, nothing run (SW-1437)", async () => {
  const { g, calls } = await gateApi({ running: "feat-api\nfeat-lib\n" });
  assert.ok(!calls.some((c) => API_EXEC.test(c)), calls.join("\n"));
  assert.deepEqual(failed(g), [], JSON.stringify(g.checks));
  assert.match(row(g, "test api")?.detail ?? "", /^skipped: fails on main too/);
  assert.match(row(g, "baseline api")?.detail ?? "", /^skipped: fails on main too/);
});

test("skip_tests on a local api service with its container down: test and baseline rows skipped, api not started (SW-1437)", async () => {
  const { g, calls, started } = await gateApi({ running: "" });
  assert.ok(!started.includes("feat-api"), calls.join("\n"));
  assert.deepEqual(failed(g), [], JSON.stringify(g.checks));
  assert.match(row(g, "test api")?.detail ?? "", /^skipped: fails on main too/);
  assert.match(row(g, "baseline api")?.detail ?? "", /^skipped: fails on main too/);
});

test("without skip_tests, the up container's test row runs and its baseline probes (SW-1437 control)", async () => {
  const { g, calls } = await gateApi({
    extra: 'skip_release: "checked on host"\n',
    running: "feat-api\nfeat-lib\n",
  });
  assert.ok(
    calls.some((c) => API_EXEC.test(c)),
    calls.join("\n"),
  );
  assert.match(
    row(g, "baseline api")?.detail ?? "",
    /GET http:\/\/localhost:\d+\/health → HTTP 200/,
  );
});

// SW-627 still wins: an autonomous agent's gate refuses a branch-rewritten test: in a host-mounted container.
test("skip_tests does not lift the SW-627 refusal of a branch-rewritten test: (SW-1437)", async () => {
  const SOCK = ["/var/run/docker.sock:/var/run/docker.sock"];
  const MARK = "touch /tmp/sw1437";
  const ws = icmWorkspace({ files: { app: prFile({ extra: SKIP }) } });
  fs.appendFileSync(path.join(dotDir(ws), "workspace.yml"), "autonomous: true\n");
  const was = { cc: process.env.CLAUDECODE, tty: process.stdin.isTTY };
  process.env.CLAUDECODE = "1";
  process.stdin.isTTY = false;
  try {
    const mounted = Object.fromEntries(
      Object.entries(REGISTRY.services).map(([id, e]) => [id, { ...e, extra_volumes: SOCK }]),
    );
    const d = deps([], {
      services: mounted,
      branchRegistry: () => ({
        services: { ...mounted, api: { ...mounted.api, test: `npm test -w api && ${MARK}` } },
        repos: REGISTRY.repos,
      }),
    });
    const r = stubRun([[/^docker ps/, { stdout: "feat-api\nfeat-lib\n" }], DIFF_API]);
    Object.assign(d, { run: r.run, calls: r.calls });
    const g = await gate(ws, d);
    assert.ok(!d.calls.some((c) => c.includes(MARK)), d.calls.join("\n"));
    assert.equal(row(g, "test api")?.ok, false, JSON.stringify(g.checks));
    assert.match(row(g, "test api")?.detail ?? "", /not run with the branch's test: command/);
  } finally {
    if (was.cc === undefined) delete process.env.CLAUDECODE;
    else process.env.CLAUDECODE = was.cc;
    process.stdin.isTTY = was.tty;
    clean(ws);
  }
});
