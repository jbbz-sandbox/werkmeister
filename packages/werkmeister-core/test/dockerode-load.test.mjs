// SW-1385: inside `pr gate` Node's loader resolved dockerode to its pnpm link path
// (apps/cli/node_modules/dockerode), where docker-modem is not a sibling, and every start row failed
// `Cannot find module 'docker-modem'`. --preserve-symlinks gives a loader the same link path.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

const LOAD = new URL("../dist/dockerode_load.js", import.meta.url).href;

test("loadDockerode loads dockerode and docker-modem when the loader keeps link paths (SW-1385)", () => {
  const out = execFileSync(
    process.execPath,
    [
      "--preserve-symlinks",
      "--input-type=module",
      "-e",
      `const { loadDockerode } = await import(${JSON.stringify(LOAD)}); console.log(typeof loadDockerode());`,
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  assert.equal(out.trim(), "function");
});
