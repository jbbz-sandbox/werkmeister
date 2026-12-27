// SW-1561: a Docker that takes the call and never answers is reported within seconds.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";

import { pinWerkmeisterRoot, useDockerEngine, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();
useDockerEngine();

const DEADLINE_MS = 15_000;

// One socket for the file: core keeps its Engine client for the process.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hung-docker-"));
const sock = path.join(tmp, "docker.sock");
const cli = path.join(tmp, "docker");
let answers = false;
let asked = 0;
let slowMs = 0; // each call answered, this late
const reply = (res) => res.setHeader("content-type", "application/json").end("[]");
const server = http.createServer((_req, res) => {
  asked++;
  if (answers) reply(res);
  else if (slowMs) setTimeout(reply, slowMs, res);
});
const listen = () => new Promise((resolve) => server.listen(sock, resolve));
const stopServer = () => {
  const closed = new Promise((resolve) => server.close(resolve));
  server.closeAllConnections();
  return closed;
};

before(async () => {
  fs.writeFileSync(cli, "#!/bin/sh\nexec sleep 600\n", { mode: 0o755 });
  await listen();
});
after(() => {
  server.closeAllConnections();
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Run *fn* with an Engine socket and a docker CLI that both take the call and never answer. */
const withHungDocker = (fn) =>
  withFixtureWorkspace(
    async (fx) => {
      answers = false;
      asked = 0;
      slowMs = 0;
      process.env.WERKMEISTER_DOCKER_BIN = cli;
      await fn(fx);
    },
    { engine: `unix://${sock}` },
  );

/** `waitForDocker` with its 5 s and 2 min limits scaled down; returns what it printed. */
async function waitScaled(onLine = () => {}) {
  const { waitForDocker } = await import("../dist/docker.js");
  const { withReporter } = await import("../dist/reporter.js");
  const lines = [];
  const emit = (e) => {
    lines.push(e.msg);
    onLine();
  };
  process.env.WERKMEISTER_TIMEOUT_SCALE = "0.02";
  try {
    const error = await withReporter({ passthrough: false, emit }, waitForDocker).then(
      () => null,
      (e) => e,
    );
    return { lines, error };
  } finally {
    delete process.env.WERKMEISTER_TIMEOUT_SCALE;
  }
}

test("budgetStatus answers with running null while Docker never does", async () => {
  const { budgetStatus } = await import("../dist/budget_status.js");
  await withHungDocker(async () => {
    let timer;
    process.env.WERKMEISTER_TIMEOUT_SCALE = "0.2"; // 1 s of silence, not 5
    const status = await Promise.race([
      budgetStatus(),
      new Promise((resolve) => {
        timer = setTimeout(resolve, DEADLINE_MS, "no answer");
      }),
    ]).finally(() => {
      clearTimeout(timer);
      delete process.env.WERKMEISTER_TIMEOUT_SCALE;
    });
    assert.notEqual(status, "no answer", `still waiting after ${DEADLINE_MS} ms`);
    assert.equal(status.running, null);
    assert.equal(status.json.docker_silent, true);
  });
});

test("waitForDocker says so at the first silence, keeps trying, then gives up", async () => {
  await withHungDocker(async () => {
    const { lines, error } = await waitScaled();
    assert.equal(error?.code, "DOCKER_UNANSWERED");
    assert.match(error.message, /Restart Docker.*stops every workspace's containers/);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /Docker isn't answering \(no reply in 5 s\)/);
    assert.ok(asked > 2, `asked ${asked} times`);
  });
});

test("waitForDocker carries on when Docker answers during the wait", async () => {
  await withHungDocker(async () => {
    const { lines, error } = await waitScaled(() => {
      answers = true;
    });
    assert.equal(error, null);
    assert.deepEqual(lines.slice(1), ["Docker is answering again"]);
  });
});

test("a Docker that takes 10 s a call is slow, not gone: the wait carries on", async () => {
  await withHungDocker(async () => {
    slowMs = 200; // 10 s at the 0.02 scale
    const { lines, error } = await waitScaled();
    assert.equal(error, null);
    assert.deepEqual(lines.slice(1), ["Docker is answering again"]);
  });
});

test("a Docker that restarts during the wait is back only once it answers", async () => {
  await withHungDocker(async () => {
    let back = false;
    let restart;
    const { lines, error } = await waitScaled(() => {
      restart ??= stopServer().then(async () => {
        await new Promise((resolve) => setTimeout(resolve, 300));
        answers = back = true;
        await listen();
      });
    });
    const returnedAfterRestart = back;
    await restart;
    assert.equal(error, null);
    assert.ok(returnedAfterRestart, "returned only after Docker was back");
    assert.deepEqual(lines.slice(1), ["Docker is answering again"]);
  });
});

test("a client slower to load than the first limit does not make a missing Docker a silent one", async () => {
  // Its own process, since the client loads once. Finding the endpoint takes 1.5 s; Docker gets 1 s.
  const bin = path.join(tmp, "slow-bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(
    path.join(bin, "docker"),
    "#!/bin/sh\nsleep 1.5\necho unix:///nonexistent/docker.sock\n",
    { mode: 0o755 },
  );
  const { DOCKER_HOST: _, ...env } = process.env;
  const js = `const { waitForDocker } = await import(${JSON.stringify(new URL("../dist/docker.js", import.meta.url).href)}); await waitForDocker(); console.log("returned");`;
  const { stdout, stderr } = await promisify(execFile)(
    process.execPath,
    ["--input-type=module", "-e", js],
    {
      env: {
        ...env,
        DOCKER_CONTEXT: "slow",
        WERKMEISTER_DOCKER_BIN: path.join(bin, "docker"),
        WERKMEISTER_TIMEOUT_SCALE: "0.2",
      },
      timeout: 60_000,
    },
  );
  assert.equal(`${stdout}${stderr}`, "returned\n");
});

test("a Docker that refuses the connection is not a silent one: no wait, nothing printed", async () => {
  await withHungDocker(async () => {
    await stopServer();
    assert.deepEqual(await waitScaled(), { lines: [], error: null });
  });
});
