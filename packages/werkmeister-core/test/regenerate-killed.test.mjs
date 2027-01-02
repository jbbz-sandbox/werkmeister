// SW-1784: a killed `pr rebase` or `pr open` left its regenerate container running under a random name.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as path from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { regenerateArgs } from "../dist/pr_regenerate.js";

const DIR = path.resolve(".");

/** What `docker run` gets, with the service's `regenerate:` set to *regenerate*. */
const argsFor = (regenerate) =>
  regenerateArgs(DIR, DIR, "/tmp/copy", "demo-api", ["api", { regenerate }], {
    run: async () => ({
      code: 0,
      stderr: "",
      stdout: JSON.stringify([
        { Config: { Image: "img" }, Mounts: [{ Type: "bind", Source: DIR, Destination: "/app" }] },
      ]),
    }),
  });

/** Runs the container's command here. As docker does, it gets the caller's stdin with `-i`, else an empty one. */
function container(args) {
  const image = args.indexOf("img");
  const stdin = args.slice(0, image).includes("-i") ? "pipe" : "ignore";
  const child = spawn("sh", args.slice(image + 1), { stdio: [stdin, "pipe", "inherit"] });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  const ended = new Promise((resolve) =>
    child.on("exit", (code, signal) => resolve(code ?? signal)),
  );
  return { child, ended, out: () => out };
}

test("the regenerate container ends when the command that started it is killed (SW-1784)", async () => {
  const c = container(await argsFor("echo up; exec sleep 20"));
  for (let i = 0; i < 100 && !c.out().includes("up"); i++) await sleep(50);
  assert.match(c.out(), /up/);
  // A killed client's end of the pipe closes, on SIGKILL too.
  c.child.stdin?.destroy();
  const end = await Promise.race([c.ended, sleep(8000, "still running", { ref: false })]);
  if (end === "still running") c.child.kill("SIGTERM");
  assert.notEqual(end, "still running");
});

test("a regenerate that is not killed still ends with its own exit code (SW-1784)", async () => {
  const c = container(await argsFor("echo done; exit 3"));
  assert.equal(await c.ended, 3);
  assert.match(c.out(), /done/);
});
