// SW-1581: a test row killed with exit 137 whose retry failed because its container had gone down read
// `retry later (no capacity)`, so people reran a row that needed more memory. A stop someone asked
// werkmeister for gives the same exit codes, so `stop()` records it and the gate tells the two apart.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { readLastStop, writeLastStop } from "../dist/agent_state.js";
import { stop } from "../dist/lifecycle.js";
import { formatGate } from "../dist/pr_lifecycle.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { useDockerEngine } from "./fixtures.mjs";
import {
  API_EXEC,
  answer,
  bare,
  clean,
  DIFF_API,
  deps,
  gate,
  icmWorkspace,
  REGISTRY,
  testRow,
} from "./gate-helpers.mjs";

useDockerEngine();

/** The real `stop("feat")` of workspace *ws*, on a fake Engine and docker; returns the containers it stopped. */
async function stopOnFakeDocker(ws) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "killed-stopped-"));
  const stopped = [];
  const api = {
    Id: "feat-api-id",
    Names: ["/feat-api"],
    State: "running",
    Status: "Up 1 hour",
    Ports: [],
    Labels: {
      "com.docker.compose.project": "werkmeister-feat",
      "com.docker.compose.service": "api",
      "com.werkmeister.feature": "feat",
      "com.werkmeister.slot": "1",
    },
  };
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, "http://engine");
    res.setHeader("content-type", "application/json");
    const name = /\/containers\/([^/]+)\/stop$/.exec(pathname)?.[1];
    if (name) stopped.push(name);
    res.statusCode = name ? 204 : pathname.endsWith("/containers/json") ? 200 : 404;
    res.end(name ? undefined : JSON.stringify(res.statusCode === 200 ? [api] : { message: "no" }));
  });
  await new Promise((r) => server.listen(path.join(dir, "docker.sock"), r));
  const fake = path.join(dir, "docker");
  // workspaceForFeature reads the container's working_dir label through `docker ps`.
  fs.writeFileSync(fake, `#!/bin/sh\necho '${ws}'\n`, { mode: 0o755 });
  const env = {
    DOCKER_HOST: `unix://${path.join(dir, "docker.sock")}`,
    WERKMEISTER_DOCKER_BIN: fake,
    // stop() hands the queue to the daemon when it has a token: never the caller's real one.
    WERKMEISTER_MCP_TOKEN: "",
    WERKMEISTER_HOST: "http://127.0.0.1:65535",
  };
  const prev = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try {
    await withReporter(collectingReporter().reporter, () => stop("feat"));
    return stopped;
  } finally {
    for (const [k, v] of Object.entries(prev))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    server.closeAllConnections();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const STATUS = /^docker inspect -f \{\{\.State\.Status\}\} \{\{\.State\.StartedAt\}\} feat-api$/;
const DOWN = { code: 1, stderr: "unable to upgrade to tcp, received 500\n" };

/** A gate whose api test row ends with 137, then *retry*; *during* runs in its first attempt. */
async function gateWith({
  retry = DOWN,
  status = "exited",
  startedBefore = "2026-12-26T00:00:00Z",
  during = () => {},
  table = [],
  over = {},
} = {}) {
  const ws = icmWorkspace();
  try {
    const d = answer(
      deps(
        [
          ...table,
          DIFF_API,
          [STATUS, { stdout: `${status} 2026-12-26T00:00:00Z\n` }],
          [/^docker inspect .*State\.Paused/, { stdout: `false ${startedBefore}\n` }],
        ],
        over,
      ),
      API_EXEC,
      [{ code: 137 }, retry],
    );
    const run = d.run;
    let first = true;
    d.run = async (bin, args, ...rest) => {
      if (first && API_EXEC.test([bin, ...bare(args)].join(" "))) {
        first = false;
        await during(ws);
      }
      return run(bin, args, ...rest);
    };
    const g = await gate(ws, d);
    return { g, row: testRow(g), text: formatGate("app", g).join("\n"), last: readLastStop(ws) };
  } finally {
    clean(ws);
  }
}

test("gate: a row killed once, its container then down with no recorded stop, fails as killed (SW-1581)", async () => {
  const { g, row, text } = await gateWith();
  assert.equal(g.ok, false);
  assert.notEqual(g.retry, true, "exit 1, not 75");
  assert.match(row.detail, /exit 1, retried once after exit 137 \(killed\)/);
  assert.match(text, /test api: .*killed \(exit 137\).*probably out of memory/s);
  assert.doesNotMatch(text, /The change didn't fail|no capacity|retry later|rerun/);
});

test("gate: a stop asked for during the row is no out-of-memory kill: rerun, exit 75 (SW-1581)", async () => {
  let stopped;
  const { g, row, last } = await gateWith({
    // What `feature stop` and the session's auto-stop both call.
    during: async (ws) => {
      stopped = await stopOnFakeDocker(ws);
    },
  });
  assert.deepEqual(stopped, ["feat-api"]);
  assert.equal(last?.asked, true);
  assert.equal(g.retry, true);
  assert.match(row.detail, /werkmeister stopped it at .*rerun `werkmeister pr open`/s);
  assert.doesNotMatch(row.detail, /out of memory/);
});

test("gate: a stop werkmeister made on its own during the row still asks for a rerun (SW-1581)", async () => {
  const { g, row } = await gateWith({
    during: (ws) =>
      writeLastStop(ws, { at: new Date().toISOString(), why: "idle ≥ 30 min", killed: [] }),
  });
  assert.equal(g.retry, true);
  assert.doesNotMatch(row.detail, /out of memory/);
});

// A stop takes containers down in turn, each with Docker's 10 s grace, so a row can begin before it reaches its own.
test("gate: a stop under way when the row began is no out-of-memory kill (SW-1581)", async () => {
  const { g, row } = await gateWith({
    during: (ws) =>
      writeLastStop(ws, {
        at: new Date(Date.now() - 20_000).toISOString(),
        why: "a `feature stop`",
        killed: [],
        asked: true,
      }),
    startedBefore: new Date(Date.now() - 3_600_000).toISOString(),
  });
  assert.equal(g.retry, true);
  assert.match(row.detail, /werkmeister stopped it at/);
  assert.doesNotMatch(row.detail, /out of memory/);
});

// A `feature stop` that failed leaves its record while the container stays up.
test("gate: an hour-old stop record doesn't excuse a kill in a container still up since (SW-1581)", async () => {
  const { g, row } = await gateWith({
    during: (ws) =>
      writeLastStop(ws, {
        at: new Date(Date.now() - 3_600_000).toISOString(),
        why: "a `feature stop`",
        killed: [],
        asked: true,
      }),
    startedBefore: new Date(Date.now() - 7_200_000).toISOString(),
  });
  assert.notEqual(g.retry, true);
  assert.match(row.detail, /probably out of memory/);
});

/** gateWith plus a row for a service the branch adds: it has no container of its own, so it runs in api's. */
async function gateWithLaterRow({ duringLater = () => {}, ...opts } = {}) {
  const services = { ...REGISTRY.services, tool: { type: "library", test: "npm test -w tool" } };
  const app = {
    ...REGISTRY.repos.app,
    services: ["api", "lib", "tool"],
    path_mappings: { ...REGISTRY.repos.app.path_mappings, "packages/tool": "tool" },
  };
  let ws;
  const r = await gateWith({
    ...opts,
    during: (w) => {
      ws = w;
    },
    table: [
      [
        /diff --name-only origin\/main\.\.\.HEAD/,
        { stdout: "apps/api/x.ts\npackages/tool/y.ts\n" },
      ],
      [
        /^docker exec feat-api sh -c npm test -w tool$/,
        {
          ...DOWN,
          // Read as the row runs.
          get code() {
            duringLater(ws);
            return DOWN.code;
          },
        },
      ],
    ],
    over: { branchRegistry: () => ({ services, repos: { app } }) },
  });
  return { ...r, later: r.g.checks.find((c) => c.name === "test tool") };
}

test("gate: a later row in the container the killed row took down doesn't ask for a rerun (SW-1581)", async () => {
  const { g, text, later } = await gateWithLaterRow();
  assert.equal(later?.ok, false, text);
  assert.match(later.detail, /feat-api went down in the killed row above/);
  assert.notEqual(g.retry, true);
  assert.doesNotMatch(text, /The change didn't fail|rerun/);
});

test("gate: a later row a recorded stop took down names the stop, not the killed row (SW-1581)", async () => {
  const { text, later } = await gateWithLaterRow({
    retry: { code: 137 },
    duringLater: (ws) =>
      writeLastStop(ws, {
        at: new Date().toISOString(),
        why: "a `feature stop`",
        killed: [],
        asked: true,
      }),
  });
  assert.match(text, /killed twice/);
  assert.match(later?.detail, /werkmeister stopped it at/);
  assert.doesNotMatch(later.detail, /killed row above/);
});

test("gate: a stop recorded before the row does not excuse a kill in it (SW-1581)", async () => {
  const { g, row } = await gateWith({
    during: (ws) =>
      writeLastStop(ws, { at: "2026-12-01T00:00:00Z", why: "idle ≥ 30 min", killed: [] }),
  });
  assert.notEqual(g.retry, true);
  assert.match(row.detail, /probably out of memory/);
});

test("gate: killed once by a restart that brought the container back still asks for a rerun (SW-1581)", async () => {
  const { g, row } = await gateWith({ status: "running", startedBefore: "2026-12-25T00:00:00Z" });
  assert.equal(g.retry, true);
  assert.match(row.detail, /feat-api restarted while this row ran/);
  assert.doesNotMatch(row.detail, /out of memory/);
});

test("gate: killed once, then failed in a container still up, is the change's own failure (SW-1581)", async () => {
  const { g, row } = await gateWith({
    status: "running",
    retry: { code: 1, stdout: "not ok 1 - api works\n" },
  });
  assert.notEqual(g.retry, true);
  assert.doesNotMatch(row.detail, /out of memory/);
});
