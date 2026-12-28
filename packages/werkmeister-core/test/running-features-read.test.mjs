// SW-1617: two ways one `docker inspect` lost every running feature, so `budget status` said "docker
// unavailable" and a start skipped the budget check. Docker is a stand-in: no real engine is touched.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import { test } from "node:test";

import { admitOrQueue, runningFeatures } from "../dist/lifecycle.js";
import { queueWorkspace, withFixtureWorkspace } from "./fixtures.mjs";

const ROW = "a\t/ws/a\t2026-12-27T19:19:00Z\t536870912\t2000000000\t0\tapi";
const GONE = "error: no such object: id2\n";

/** `docker ps` lists two ids; `docker inspect` answers *inspect*, given its --format. */
const docker = (inspect) => (cmd) =>
  cmd[1] === "ps"
    ? { status: 0, stdout: "id1\nid2\n", stderr: "" }
    : { status: 0, stdout: "", stderr: "", ...inspect(cmd[3]) };

test("a container removed between ps and inspect leaves the others running", () => {
  const read = (stderr) =>
    runningFeatures(docker(() => ({ status: 1, stdout: `${ROW}\n`, stderr })));
  assert.deepEqual(
    read(GONE)?.map((f) => f.feature),
    ["a"],
  );
  // Older CLIs capitalise it.
  assert.equal(read("Error: No such object: id2\n")?.length, 1);
});

test("every container removed between the two calls reads as none running", () => {
  const stderr = `error: no such object: id1\n${GONE}`;
  assert.deepEqual(runningFeatures(docker(() => ({ status: 1, stdout: "\n", stderr }))), []);
});

test("any other inspect failure still reads as unreadable, beside a removed container too", () => {
  const other = "error during connect: Get http://docker/v1.48/containers/id1/json: EOF\n";
  for (const stderr of [other, GONE + other, ""])
    assert.equal(
      runningFeatures(docker(() => ({ status: 1, stdout: `${ROW}\n`, stderr }))),
      null,
      JSON.stringify(stderr),
    );
});

// The docker CLI knows this field as NanoCPUs. Given the API's NanoCpus it falls back to the raw reply, where a
// field the engine left out is an error; kiri leaves out MemoryReservation, so every read failed there.
test("the format reads an engine whose reply leaves out MemoryReservation", () => {
  const kiri = docker((format) =>
    /\.HostConfig\.NanoCpus\b/.test(format)
      ? {
          status: 1,
          stdout: "\n",
          stderr:
            'template parsing error: template: :1:207: executing "" at <.HostConfig.MemoryReservation>: map has no entry for key "MemoryReservation"\n',
        }
      : { stdout: `${ROW.replace("536870912", "0")}\n` },
  );
  assert.deepEqual(
    runningFeatures(kiri)?.map((f) => [f.feature, f.cpus]),
    [["a", 2]],
  );
});

test("a start is checked against the features left when a container is removed mid-read", () =>
  withFixtureWorkspace(
    async (fx) => {
      // 4 GiB held by a person's feature: nothing to preempt, so the 1 GiB start must wait.
      const row = `held\t${fx.root}/held\t2026-12-27T19:19:00Z\t4294967296\t1000000000\t0\tapi`;
      // Over the fixture's own fake, which its env already points at.
      fs.writeFileSync(
        process.env.WERKMEISTER_DOCKER_BIN,
        `#!/bin/sh\ncase "$1" in\n  ps) echo id1; echo id2 ;;\n  inspect) echo '${row}'; echo 'error: no such object: id2' >&2; exit 1 ;;\nesac\n`,
      );
      const ws = await queueWorkspace("next");
      assert.equal(await admitOrQueue("next", ws, false), 1);
    },
    { config: { budget: { memory: "4G", cpus: 8 } } },
  ));
