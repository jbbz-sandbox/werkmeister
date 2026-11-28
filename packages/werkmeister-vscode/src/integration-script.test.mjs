// SW-1218: the integration step's exit code comes from the extension host runner's line, not from how
// VS Code shuts down afterwards. Stand-in children play each ending.
import assert from "node:assert/strict";
import { test } from "node:test";
import { RUNNER_OK, runIntegration } from "../scripts/integration.mjs";

const child = (body) => [process.execPath, ["-e", body]];
const say = (line) => `console.log(${JSON.stringify(`  8 passing\n${line}`)});`;

const CASES = [
  ["runner 0, then a clean exit", say(RUNNER_OK), 0],
  [
    "runner 0, then a SIGSEGV",
    `${say(RUNNER_OK)} setTimeout(() => process.kill(process.pid, "SIGSEGV"), 50);`,
    0,
  ],
  ["runner 0, then a crash exit 1", `${say(RUNNER_OK)} setTimeout(() => process.exit(1), 50);`, 0],
  ["runner 1", `${say("Extension host test runner exit code: 1")} process.exitCode = 1;`, 1],
  ["no runner line, exit 1", "process.exitCode = 1;", 1],
];
for (const [name, body, want] of CASES)
  test(name, async () => {
    const [cmd, args] = child(body);
    assert.equal(await runIntegration(cmd, args, 5_000), want);
  });

test("runner 0, then a hang: killed after the grace and passes", async () => {
  const [cmd, args] = child(`${say(RUNNER_OK)} setInterval(() => {}, 1000);`);
  const started = Date.now();
  assert.equal(await runIntegration(cmd, args, 300), 0);
  const took = Date.now() - started;
  assert.ok(took >= 300 && took < 10_000, `ended in ${took} ms`);
});
