// SW-1577: `next_wave:` in config.yaml names this machine, and `issue ready` offers it only its own work
// and what no machine has yet.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import * as YAML from "yaml";
import { check, load } from "../dist/global_config.js";
import { jiraTracker } from "../dist/issue_trackers/jira.js";
import {
  isForMachine,
  waveLabels,
  waveMachine,
  waveMachineProblems,
} from "../dist/wave_machine.js";
import { withSandboxHome } from "./fixtures.mjs";

for (const k of ["JIRA_BASE_URL", "JIRA_EMAIL", "JIRA_API_TOKEN"]) delete process.env[k];

const problems = (text) => waveMachineProblems(YAML.parse(text) ?? {});

test("valid settings, and none at all, have no problems", () => {
  assert.deepEqual(problems("version: 1"), []);
  assert.deepEqual(problems("next_wave: { machine: mac }"), []);
  assert.deepEqual(
    problems("next_wave: { machine: mac, machines: { mac: all, w9r-ec2: some } }"),
    [],
  );
});

test("each fault is named", () => {
  const rule = "must be lowercase letters, digits and single hyphens";
  assert.deepEqual(problems("next_wave:"), ["next_wave must be a map with machine: <name>"]);
  assert.deepEqual(problems("next_wave: { labels: [wave-ec2] }"), [`next_wave.machine ${rule}`]);
  assert.deepEqual(problems("next_wave: { machine: My Mac }"), [`next_wave.machine ${rule}`]);
  assert.deepEqual(problems("next_wave: { machine: mac, machines: [mac] }"), [
    "next_wave.machines must be a map of machine name to what it takes",
  ]);
  assert.deepEqual(problems("next_wave: { machine: mac, machines: { EC2: x, ec2: } }"), [
    `next_wave.machines.EC2: the name ${rule}`,
    "next_wave.machines.ec2 must say what the machine takes",
    "next_wave.machines has no entry for this machine (mac)",
  ]);
});

test("waveMachine: the name, null when not set, and a throw when invalid", () => {
  assert.equal(waveMachine({ next_wave: { machine: "ec2" } }), "ec2");
  assert.equal(waveMachine({}), null);
  assert.throws(() => waveMachine({ next_wave: { machine: "" } }), /next_wave\.machine must be/);
});

test("machine config --check's problems include an invalid next_wave and accept a valid one", async () => {
  const found = (config) =>
    withSandboxHome(() => check(load()).filter((p) => p.startsWith("next_wave")), { config });
  assert.deepEqual(await found("next_wave: { machine: ec2 }\n"), []);
  assert.equal((await found("next_wave: { machine: EC2 }\n")).length, 1);
});

test("a board with both machines' leads: each machine gets its own, plus what no machine or both have", async () => {
  const board = [
    ["SW-1", ["wave-mac"]],
    ["SW-2", ["Wave-EC2", "docs"]],
    ["SW-3", ["metrics"]],
    ["SW-4", []],
    ["SW-5", ["wave-mac", "wave-ec2"]],
    ["SW-6", ["wave-ec2-large"]],
  ];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) =>
    Response.json(
      String(url).includes("/configuration")
        ? { columnConfig: { columns: [{ name: "To Do", statuses: [{ id: "1" }] }] } }
        : {
            total: board.length,
            issues: board.map(([key, labels]) => ({ key, fields: { summary: key, labels } })),
          },
    );
  const readyOn = (machine) =>
    withSandboxHome(
      async (home) => {
        fs.writeFileSync(path.join(home, "secrets.env"), "JIRA_API_TOKEN_X_ATLASSIAN_NET=tok\n");
        const scope = { site: "https://x.atlassian.net", email: "a@b.c", project: "SW" };
        const ready = await jiraTracker(scope, "sw").listReady({ id: "1", ready: "To Do" });
        return ready.filter((i) => isForMachine(i, waveMachine())).map((i) => i.ref);
      },
      { config: `next_wave: { machine: ${machine} }\n` },
    );
  try {
    assert.deepEqual(await readyOn("mac"), ["SW-1", "SW-3", "SW-4", "SW-5"]);
    assert.deepEqual(await readyOn("ec2"), ["SW-2", "SW-3", "SW-4", "SW-5"]);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(waveLabels({ labels: ["Wave-EC2", "docs"] }), ["wave-ec2"]);
});
