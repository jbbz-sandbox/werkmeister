/**
 * SW-1526: the `werkmeister` wrapper run as a child of `node --test` inherits NODE_TEST_CONTEXT, so
 * the SW-239 guard in sandboxRoot() took a real CLI run for an unpinned test.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const WRAPPER = path.resolve(fileURLToPath(import.meta.url), "../../../werkmeister");
const CONFIG = path.resolve(WRAPPER, "../../../packages/werkmeister-core/dist/config.js");

let tmp: string;
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wrapper-test-context-")));
  fs.copyFileSync(WRAPPER, path.join(tmp, "werkmeister"));
  fs.mkdirSync(path.join(tmp, "dist"));
  // Stands in for the CLI: the real guard, and whether the test marker still reaches it.
  fs.writeFileSync(
    path.join(tmp, "dist/main.mjs"),
    `const { sandboxRoot } = await import(${JSON.stringify(pathToFileURL(CONFIG).href)});
console.log(sandboxRoot() + "|" + process.env.NODE_TEST_CONTEXT);
`,
  );
  fs.writeFileSync(path.join(tmp, "dist/main.js"), 'import("./main.mjs");\n');
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function run(cmd: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  return spawnSync(cmd, args, {
    encoding: "utf8",
    env: {
      ...env,
      PATH: process.env.PATH,
      HOME: tmp,
      WERKMEISTER_NODE: process.execPath,
      NODE_TEST_CONTEXT: "child-v8",
    },
  });
}

describe("werkmeister wrapper under node --test", () => {
  it("passes the sandboxRoot() guard in a fixture, keeping the marker for the Docker and telepresence guards", () => {
    const r = run("bash", [path.join(tmp, "werkmeister"), "workspace", "new"], {
      WERKMEISTER_FIXTURE: "1",
    });
    expect(r.stderr).toBe("");
    expect(r.stdout).toBe(`${tmp}|child-v8\n`);
  });

  it("leaves the guard on outside a fixture, where the run could reach the real HOME", () => {
    const r = run("bash", [path.join(tmp, "werkmeister"), "infra", "connect"]);
    expect(r.stderr).toContain("without pinWerkmeisterRoot()");
  });

  it("leaves the guard on for code that doesn't go through the wrapper", () => {
    const r = run(process.execPath, [path.join(tmp, "dist/main.js")]);
    expect(r.stderr).toContain("without pinWerkmeisterRoot()");
  });
});
