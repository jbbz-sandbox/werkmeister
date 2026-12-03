/**
 * SW-1412: the `werkmeister` wrapper starts node without `--preserve-symlinks`, whether it came in as
 * NODE_PRESERVE_SYMLINKS or in NODE_OPTIONS. With it, the loader keeps pnpm link paths and lazy
 * externals (dockerode, @aws-sdk/client-sqs) fail to find their own dependencies.
 */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const WRAPPER = path.resolve(fileURLToPath(import.meta.url), "../../../werkmeister");

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wrapper-env-"));
  fs.copyFileSync(WRAPPER, path.join(tmp, "werkmeister"));
  fs.mkdirSync(path.join(tmp, "dist"));
  fs.writeFileSync(path.join(tmp, "dist/main.js"), "");
  // Stands in for node: prints the two settings the wrapper hands it.
  fs.writeFileSync(
    path.join(tmp, "node"),
    '#!/bin/sh\nprintf "%s|%s" "${NODE_PRESERVE_SYMLINKS-unset}" "${NODE_OPTIONS-unset}"\n',
    { mode: 0o755 },
  );
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function run(env: NodeJS.ProcessEnv): [string, string] {
  const out = execFileSync("bash", [path.join(tmp, "werkmeister"), "pr", "gate"], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: tmp, WERKMEISTER_NODE: path.join(tmp, "node"), ...env },
  });
  return out.split("|") as [string, string];
}

describe("werkmeister wrapper", () => {
  it("drops NODE_PRESERVE_SYMLINKS", () => {
    expect(run({ NODE_PRESERVE_SYMLINKS: "1" })[0]).toBe("unset");
  });

  it("drops --preserve-symlinks and --preserve-symlinks-main from NODE_OPTIONS, keeping the rest", () => {
    expect(
      run({
        NODE_OPTIONS:
          "--preserve-symlinks --max-old-space-size=4096 --preserve-symlinks-main --enable-source-maps",
      })[1].trim(),
    ).toBe("--max-old-space-size=4096 --enable-source-maps");
  });

  it("leaves NODE_OPTIONS without the flag alone", () => {
    expect(run({ NODE_OPTIONS: "--max-old-space-size=4096" })[1]).toBe("--max-old-space-size=4096");
  });
});
