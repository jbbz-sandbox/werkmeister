// SW-1626: a detached gate gave up after 30 min in the capacity queue and had to be started again by hand,
// and that run started every row again. It now waits up to 4 h, says so when it gives up, and the next run
// keeps the rows that passed.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import * as path from "node:path";
import { test } from "node:test";
import timers from "node:timers/promises";

import * as pr from "../dist/pr_lifecycle.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withFixtureWorkspace, writeSessions } from "./fixtures.mjs";

pinWerkmeisterRoot();

const { defaultDeps, gateTests } = pr;

const init = (fx) =>
  withReporter(collectingReporter(), () => initWorkspace({}, fx.workspace, { build: false }));

/** `pr gate --tests` for a stopped `lib` while another workspace holds the budget until poll *freeAt*. */
async function gateBehindHolder(opts, freeAt) {
  let polls = 0;
  const said = [];
  const real = timers.setTimeout;
  const result = await withFixtureWorkspace(
    async (fx) => {
      await init(fx);
      timers.setTimeout = async () => {
        if (++polls !== freeAt) return;
        const config = fs.readFileSync(fx.configFile, "utf8");
        const grown = config.replace(/cpus: 6\b/, "cpus: 12");
        assert.notEqual(grown, config, "the fixture's budget was found and grown");
        fs.writeFileSync(fx.configFile, grown);
      };
      syncBuiltinESMExports();
      process.env.WERKMEISTER_HEARTBEAT_MS = "50";
      try {
        const reporter = { passthrough: false, emit: (e) => said.push(e.msg ?? e.chunk) };
        return await withReporter(reporter, () =>
          gateTests(fx.workspace, undefined, defaultDeps(opts)),
        );
      } finally {
        delete process.env.WERKMEISTER_HEARTBEAT_MS;
        timers.setTimeout = real;
        syncBuiltinESMExports();
      }
    },
    {
      gate: true,
      running: [],
      config: { budget: { cpus: 6 } },
      containers: [
        {
          feature: "holder",
          workspace: "holder",
          startedAt: "2026-11-13T00:00:00Z",
          memory: 0,
          nanoCpus: 6e9,
        },
      ],
    },
  );
  return { ...result, out: result.lines.join("\n"), polls, said: said.join("\n") };
}

test("a detached gate whose room frees after 32 min runs its rows in that same run (SW-1626)", async () => {
  const { ok, out, polls, said } = await gateBehindHolder({ detached: true }, 128);
  assert.equal(ok, true, out);
  assert.equal(polls, 128, "15 s each");
  assert.match(out, /✓ test lib: /);
  assert.match(said, /Waiting for capacity to start lib: position 1, up to 240 min/);
  assert.match(said, /still waiting for capacity to start lib: queue position 1, .* min left/);
});

test("a gate that isn't detached still gives up after 30 min (SW-1626)", async () => {
  const { ok, retry, out, polls } = await gateBehindHolder(undefined, 128);
  assert.equal(ok, false, out);
  assert.equal(retry, true, out);
  assert.ok(polls <= 120, `${polls} polls of 15 s`);
  assert.match(out, /- test lib: not run: waiting on capacity/);
});

const REGISTRY = `services:
  lib: { type: cli, repo: app, path: packages/lib, test: "echo lib" }
  tool: { type: cli, repo: app, path: packages/tool, test: "echo tool" }
repos:
  app:
    services: [lib, tool]
    lint: "echo lint"
    path_mappings: { packages/lib: lib, packages/tool: tool }
`;

const git = (dir, ...args) =>
  execFileSync(
    "git",
    ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
    { encoding: "utf8", stdio: "pipe" },
  ).trim();

/** The rows run by a second `pr gate --tests` after a first found no room for `tool`; *between* runs in between. */
function secondRun(between = () => ({}), services = REGISTRY) {
  return withFixtureWorkspace(
    async (fx) => {
      await init(fx);
      fs.mkdirSync(path.join(fx.repo, "packages/tool"), { recursive: true });
      fs.writeFileSync(path.join(fx.repo, "packages/tool/index.js"), "tool\n");
      const rows = () =>
        [...fs.readFileSync(fx.dockerLog, "utf8").matchAll(/^exec \S+ echo (\w+)$/gm)].map(
          (m) => m[1],
        );
      let room = false;
      const run = (over) =>
        gateTests(fx.workspace, undefined, {
          ...defaultDeps(),
          startService: async (_ws, _feature, svc) => {
            if (svc === "tool" && !room)
              throw Object.assign(new Error("No capacity to start tool"), { code: "NO_CAPACITY" });
          },
          ...over,
        });
      const first = await run();
      assert.equal(first.retry, true, first.lines.join("\n"));
      assert.deepEqual(rows(), ["lint", "lib"], "the rows with a container ran");
      room = true;
      const over = await between(fx, run);
      const second = await run(over);
      assert.equal(second.ok, true, second.lines.join("\n"));
      return { ran: rows().slice(2), out: second.lines.join("\n") };
    },
    { gate: true, services, workspaceServices: ["lib", "tool"] },
  );
}

test("the next run compares the coverage of the rows it kept, from when the first run began (SW-1744)", async () => {
  const hoursAgo = (h) => new Date(Date.now() - h * 3_600_000);
  const { ran, out } = await secondRun((fx) => {
    // As if the first run began two hours ago, and its lib row wrote this report an hour ago.
    const record = path.join(fx.workspace, ".werkmeister/logs/gate-rows-app.json");
    const rows = JSON.parse(fs.readFileSync(record, "utf8"));
    fs.writeFileSync(record, JSON.stringify({ ...rows, since: hoursAgo(2).toISOString() }));
    const exclude = git(
      fx.repo,
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "info/exclude",
    );
    fs.mkdirSync(path.dirname(exclude), { recursive: true });
    fs.appendFileSync(exclude, "coverage/\n");
    const report = path.join(fx.repo, "packages/lib/coverage/coverage-summary.json");
    const of = (pct) => ({ total: 100, covered: pct, pct });
    const total = { lines: of(90), branches: of(90), functions: of(90), statements: of(90) };
    fs.mkdirSync(path.dirname(report));
    fs.writeFileSync(report, JSON.stringify({ total }));
    fs.utimesSync(report, hoursAgo(1), hoursAgo(1));
    const head_sha = git(fx.repo, "merge-base", "origin/main", "HEAD");
    const { run } = defaultDeps();
    return {
      run: async (bin, args, ...rest) => {
        if (bin !== "gh") return run(bin, args, ...rest);
        if (args[0] === "run") {
          const summary = path.join(args[args.indexOf("-D") + 1], "summary.json");
          fs.writeFileSync(summary, JSON.stringify({ packages: { lib: { lines: 95 } } }));
        }
        const stdout = JSON.stringify({ workflow_runs: [{ id: 1, head_sha }] });
        return { code: 0, stdout, stderr: "" };
      },
    };
  }, `${REGISTRY}    coverage_check: { workflow: ci.yml, max_drop: 1 }\n`);
  assert.deepEqual(ran, ["tool"], out);
  assert.match(out, /✓ coverage: warning: lib lines 90 % \(was 95 %, -5 points, limit 1\)/);
});

test("the next run on the same files, base and commands starts with the rows that had no room (SW-1626)", async () => {
  const { ran, out } = await secondRun();
  assert.deepEqual(ran, ["tool"], out);
  assert.match(out, /✓ lint: skipped: passed in the gate run of \S+, which ended `retry later`/);
  assert.match(out, /✓ test lib: skipped: its test passed in the gate run of /);
  assert.match(out, /✓ test tool: echo tool → exit 0/);
});

test("rows kept by one run that gave up are still kept after a second one gives up (SW-1626)", async () => {
  const { ran, out } = await secondRun(async (_fx, run) => {
    const again = await run({
      startService: async () => {
        throw Object.assign(new Error("No capacity to start tool"), { code: "NO_CAPACITY" });
      },
    });
    assert.equal(again.retry, true, again.lines.join("\n"));
  });
  assert.deepEqual(ran, ["tool"], out);
});

const reruns = {
  "a changed file": (fx) => {
    fs.appendFileSync(path.join(fx.repo, "packages/lib/index.js"), "more\n");
  },
  "a moved base": (fx) => {
    const source = path.join(fx.root, "repos", "app");
    git(source, "fetch", "-q", "origin", "main");
    git(source, "switch", "-q", "--detach", "origin/main");
    fs.writeFileSync(path.join(source, "other.js"), "code\n");
    git(source, "add", "-A");
    git(source, "commit", "-q", "-m", "main moves");
    git(source, "push", "-q", "origin", "HEAD:main");
    git(fx.repo, "fetch", "-q", "origin", "main");
  },
  "a changed test command": () => {
    const deps = defaultDeps();
    const lib = { ...deps.services.lib, test: "echo lib2" };
    return { services: { ...deps.services, lib } };
  },
};
for (const [what, change] of Object.entries(reruns))
  test(`${what} reruns the rows that passed (SW-1626)`, async () => {
    const { ran, out } = await secondRun(change);
    assert.deepEqual(ran.map((r) => r.replace("2", "")).sort(), ["lib", "lint", "tool"], out);
  });

test("a served service's kept test row never stands in for its baseline (SW-1626)", async () => {
  await withFixtureWorkspace(
    async (fx) => {
      await init(fx);
      fs.mkdirSync(path.join(fx.repo, "packages/tool"), { recursive: true });
      fs.writeFileSync(path.join(fx.repo, "packages/tool/index.js"), "tool\n");
      git(fx.repo, "add", "-A");
      git(fx.repo, "commit", "-q", "-m", "tool");
      let room = false;
      let probes = 0;
      const d = {
        ...defaultDeps(),
        probe: async () => {
          probes++;
          return { ok: false, detail: "HTTP 500" };
        },
        startService: async (_ws, _feature, svc) => {
          if (svc === "tool" && !room)
            throw Object.assign(new Error("No capacity to start tool"), { code: "NO_CAPACITY" });
        },
      };
      const first = await gateTests(fx.workspace, undefined, d);
      assert.equal(first.retry, true, first.lines.join("\n"));
      assert.equal(probes, 0, "--tests runs no baseline");
      room = true;
      const second = await pr.gatePrs(fx.workspace, undefined, d);
      const out = second.lines.join("\n");
      assert.match(out, /✗ baseline lib: .*HTTP 500/);
      assert.match(out, /✓ test lib: echo lib → exit 0/);
      assert.match(out, /✓ lint: skipped: passed in the gate run of /);
    },
    {
      gate: true,
      services: REGISTRY.replace("lib: { type: cli,", "lib: { type: api, port_offset: 1,"),
      workspaceServices: ["lib", "tool"],
    },
  );
});

test("a detached gate that gives up tells the open session, naming the rows it did not test (SW-1626)", async () => {
  await withFixtureWorkspace(async (fx) => {
    const nudge = path.join(fx.workspace, ".werkmeister", "resume-nudge.json");
    const lines = [
      "app: gate retry later (no capacity)",
      "  ✓ lint: echo lint → exit 0",
      "  - start tool: No capacity to start tool for 'demo' after 240 min\n      running: holder",
      "  - test tool: not run: waiting on capacity (see the start row)",
    ];
    pr.detachedGaveUp(fx.workspace, "pr gate --tests", lines);
    assert.equal(fs.existsSync(nudge), false, "no session is open");
    const at = new Date().toISOString();
    writeSessions(fx.workspace, { s1: { status: "idle", at, last: at } });
    pr.detachedGaveUp(fx.workspace, "pr gate --tests", lines);
    const { message } = JSON.parse(fs.readFileSync(nudge, "utf8"));
    assert.match(message, /^`werkmeister pr gate --tests --detach` gave up \(no capacity\)/);
    assert.match(message, /Not tested: test tool\. Give the same command again/);
  });
});
