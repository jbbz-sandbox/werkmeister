// SW-1678: the fast route gave the build and the tests as separate commands, so after a failed build
// the tests ran on the old dist/. This runs the documented commands with a stub pnpm and node.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

const { validate } = parse(
  fs.readFileSync(new URL("../../../.werkmeister/services.yaml", import.meta.url), "utf8"),
).services["werkmeister-core"];
const route = validate.slice(
  validate.indexOf("Fast route for a core-only change"),
  validate.indexOf("Those two skip the load wait"),
);
const commands = [...route.matchAll(/with-temp-home --no-wait sh -c '([^']+)'/g)].map((m) => m[1]);

/** Run *command* with stubs that log each call; the build exits *build*. */
async function runRoute(command, build) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fast-route-"));
  const log = path.join(dir, "calls");
  const stub = (name, body) =>
    fs.writeFileSync(path.join(dir, name), `#!/bin/sh\necho "${name} $*" >>"${log}"\n${body}\n`, {
      mode: 0o755,
    });
  stub("pnpm", `case "$*" in *build*) exit ${build} ;; esac`);
  stub("node", "exit 0");
  try {
    const code = await new Promise((resolve) => {
      execFile("/bin/sh", ["-c", command.replace("<file>", "x")], { env: { PATH: dir } }, (err) =>
        resolve(err ? err.code : 0),
      );
    });
    return { code, calls: fs.readFileSync(log, "utf8").trim().split("\n") };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("each fast-route command builds first, and a failed build runs no test", async () => {
  assert.equal(commands.length, 2, route);
  for (const command of commands) {
    const passed = await runRoute(command, 0);
    assert.equal(passed.code, 0, command);
    assert.equal(passed.calls.length, 2, command);
    assert.match(passed.calls[0], /^pnpm turbo run build --filter=werkmeister$/);
    assert.match(passed.calls[1], /^(node --test |pnpm run test:changed$)/);

    const failed = await runRoute(command, 1);
    assert.equal(failed.code, 1, command);
    assert.deepEqual(failed.calls, passed.calls.slice(0, 1), command);
  }
  assert.match(route, /run no test after a failed build/);
});
