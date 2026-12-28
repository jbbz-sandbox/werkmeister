/**
 * SW-1638: a GUI app (VS Code from the Dock, launchd) hands the `werkmeister` wrapper a PATH with no
 * Homebrew or installer node, so it also tries those two paths.
 */
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const WRAPPER = path.resolve(fileURLToPath(import.meta.url), "../../../werkmeister");
const BREW = "opt/homebrew/bin/node";
const LOCAL = "usr/local/bin/node";

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wrapper-node-"));
  fs.copyFileSync(WRAPPER, path.join(tmp, "werkmeister"));
  fs.mkdirSync(path.join(tmp, "dist"));
  fs.writeFileSync(path.join(tmp, "dist/main.js"), "");
  // Only the tools the wrapper runs: a host's own /usr/bin/node must not answer for the fallback.
  fs.mkdirSync(path.join(tmp, "bin"));
  for (const tool of ["dirname", "readlink", "ls", "sort", "tail"]) {
    const found = execFileSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim();
    fs.symlinkSync(found, path.join(tmp, "bin", tool));
  }
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** Stands in for node: prints where it was found. */
function fakeNode(rel: string, mode = 0o755): void {
  const file = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `#!/bin/sh\nprintf '%s' '${rel}'\n`, { mode });
}

function run() {
  return spawnSync("/bin/bash", [path.join(tmp, "werkmeister"), "feature", "resume"], {
    encoding: "utf8",
    env: { PATH: path.join(tmp, "bin"), HOME: tmp, WERKMEISTER_NODE_PREFIX: tmp },
  });
}

describe("werkmeister wrapper node lookup", () => {
  it.each([BREW, LOCAL])("finds %s when PATH and nvm have no node", (rel) => {
    fakeNode(rel);
    expect(run().stdout).toBe(rel);
  });

  it("takes Homebrew's node before /usr/local's", () => {
    fakeNode(BREW);
    fakeNode(LOCAL);
    expect(run().stdout).toBe(BREW);
  });

  it("skips a path that is not executable", () => {
    fakeNode(BREW, 0o644);
    fakeNode(LOCAL);
    expect(run().stdout).toBe(LOCAL);
  });

  it("keeps nvm ahead of the fallback", () => {
    fakeNode(".nvm/versions/node/v22.18.0/bin/node");
    fakeNode(BREW);
    expect(run().stdout).toBe(".nvm/versions/node/v22.18.0/bin/node");
  });

  it("falls back past an nvm version with no node in it", () => {
    fs.mkdirSync(path.join(tmp, ".nvm/versions/node/v22.18.0"), { recursive: true });
    fakeNode(LOCAL);
    expect(run().stdout).toBe(LOCAL);
  });

  it("adds both folders to the end of PATH, so the CLI finds docker beside that node", () => {
    fakeNode(LOCAL);
    fs.writeFileSync(path.join(tmp, LOCAL), "#!/bin/sh\nprintf '%s' \"$PATH\"\n");
    expect(run().stdout).toBe(
      [
        path.join(tmp, "bin"),
        path.dirname(path.join(tmp, BREW)),
        path.join(tmp, "usr/local/bin"),
      ].join(":"),
    );
  });

  it("still fails when no location has a node", () => {
    const r = run();
    expect(r.stderr).toContain("could not locate a node runtime");
    expect(r.status).toBe(1);
  });
});
