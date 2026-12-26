// SW-1552: a gate that is stopped or killed must take the test row it started in the container with it.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { clean, icmWorkspace } from "./gate-helpers.mjs";

const helpers = new URL("./gate-helpers.mjs", import.meta.url).href;
const lifecycle = new URL("../dist/pr_lifecycle.js", import.meta.url).href;

// A gate whose `docker exec` runs on this host the way docker runs it: the row outlives its client, and
// has a stdin only with -i.
const GATE = `
import { spawn } from "node:child_process";
const { DIFF_API, deps, gate, REGISTRY } = await import(${JSON.stringify(helpers)});
const { stopGateOnSignal } = await import(${JSON.stringify(lifecycle)});
const [ws, pidFile] = process.argv.slice(1);
stopGateOnSignal(ws); // as \`werkmeister pr\` does
const api = { ...REGISTRY.services.api, test: "echo $$ > " + pidFile + "; exec sleep 300" };
const d = deps([DIFF_API], { services: { ...REGISTRY.services, api } });
const stub = d.run;
d.run = (bin, args, ...rest) => {
  if (bin !== "docker" || args[0] !== "exec" || !args.some((a) => a.includes(pidFile)))
    return stub(bin, args, ...rest);
  const stdin = args.includes("-i") ? "pipe" : "ignore";
  const child = spawn("sh", args.slice(args.indexOf("sh") + 1), {
    stdio: [stdin, "ignore", "ignore"],
    detached: true,
  });
  return new Promise((r) =>
    child.on("close", (code) => r({ stdout: "", stderr: "", code: code ?? 1 })),
  );
};
await gate(ws, d);
`;

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function until(what, done) {
  for (const end = Date.now() + 20_000; Date.now() < end; ) {
    if (done()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
}

for (const signal of ["SIGTERM", "SIGHUP", "SIGINT", "SIGKILL"])
  test(`a gate ended by ${signal} ends its test row (SW-1552)`, async () => {
    const ws = icmWorkspace();
    const pidFile = path.join(ws, "row.pid");
    let row = 0;
    const child = spawn(process.execPath, ["--input-type=module", "-e", GATE, ws, pidFile], {
      stdio: ["ignore", "ignore", "inherit"],
    });
    const exited = new Promise((r) => child.on("close", (code, sig) => r({ code, sig })));
    try {
      await until("the row to start", () => {
        assert.equal(child.exitCode, null, "the gate ended before its row started");
        row = fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, "utf8")) : 0;
        return row > 0;
      });
      child.kill(signal);
      const { code, sig } = await exited;
      assert.ok(code !== 0 || sig, "a stopped gate must not exit 0");
      await until("the row to end", () => !alive(row));
      if (signal === "SIGKILL") return;
      // budget status reads a fresh last-exec as a run in flight, and the Stop guard a gate-running.
      for (const marker of ["last-exec", "gate-running"])
        assert.ok(!fs.existsSync(path.join(ws, ".werkmeister", marker)), marker);
    } finally {
      child.kill("SIGKILL");
      if (row && alive(row)) process.kill(row, "SIGKILL");
      clean(ws);
    }
  });
