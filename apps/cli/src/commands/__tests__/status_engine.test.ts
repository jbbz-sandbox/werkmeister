/**
 * SW-1419: when the Docker Engine client can't load or can't reach the daemon, `feature status`
 * prints that error and its cause and exits non-zero, instead of "No active features".
 */
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const loader = vi.hoisted(() => ({ fail: null as Error | null }));
vi.mock("../../../../../packages/werkmeister-core/src/dockerode_load.ts", async (orig) => {
  // Typed inline: a type import of core's source would put it under this package's rootDir.
  const real = await orig<{ loadDockerode: () => unknown }>();
  return {
    loadDockerode: () => {
      if (loader.fail) throw loader.fail;
      return real.loadDockerode();
    },
  };
});

const MAIN = path.resolve(fileURLToPath(import.meta.url), "../../../../dist/main.js");
const PORTS = path.resolve(
  fileURLToPath(import.meta.url),
  "../../../lib/__tests__/fixtures/ports.yaml",
);
vi.stubEnv("WERKMEISTER_TELEPRESENCE_BIN", "/mocked/telepresence");
// vitest.config.ts points DOCKER_HOST at a socket that doesn't exist, so the connect fails.
const DEAD_SOCKET = process.env.DOCKER_HOST as string;

let home: string;
let realHome: string | undefined;
let out: string[];
beforeEach(() => {
  realHome = process.env.HOME;
  home = fs.mkdtempSync(path.join(os.tmpdir(), "status-engine-"));
  fs.mkdirSync(path.join(home, ".werkmeister"));
  fs.mkdirSync(path.join(home, "stub"));
  fs.writeFileSync(path.join(home, ".werkmeister", "config.yaml"), "version: 1\n");
  fs.writeFileSync(path.join(home, ".werkmeister", "services.yaml"), "services: {}\n");
  fs.copyFileSync(PORTS, path.join(home, ".werkmeister", "ports.yaml"));
  process.env.HOME = home;
  out = [];
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => {
    out.push(a.join(" "));
  });
  loader.fail = null;
  // docker.ts keeps one client per module: a fresh module per case loads it again.
  vi.resetModules();
});
afterEach(() => {
  process.env.HOME = realHome;
  fs.rmSync(home, { recursive: true, force: true });
});

describe("feature status with no Engine client (SW-1419)", () => {
  it("fails with the loader's error when dockerode won't load", async () => {
    loader.fail = Object.assign(new Error("Cannot find module 'docker-modem'"), {
      code: "MODULE_NOT_FOUND",
    });
    const { run } = await import("../status.js");
    await expect(run({})).rejects.toThrow(/Docker.*Cannot find module 'docker-modem'/s);
    expect(out.join("\n")).not.toContain("No active features");
  });

  it("fails with the connect error when the daemon socket is missing", async () => {
    const { run } = await import("../status.js");
    await expect(run({})).rejects.toThrow(/Docker.*ENOENT/s);
    expect(out.join("\n")).not.toContain("No active features");
  });

  it("exits non-zero from the built CLI, printing the cause", async () => {
    const env = {
      HOME: home,
      PATH: path.join(home, "stub"),
      DOCKER_HOST: DEAD_SOCKET,
      WERKMEISTER_HOST: "http://127.0.0.1:65535",
      WERKMEISTER_TEMP_HOME: home,
    };
    const res = await promisify(execFile)(process.execPath, [MAIN, "feature", "status"], {
      env,
      timeout: 120_000,
    }).then(
      (r) => ({ code: 0, text: r.stdout + r.stderr }),
      (e: { code: number; stdout: string; stderr: string }) => ({
        code: e.code,
        text: e.stdout + e.stderr,
      }),
    );
    expect(res.text).toMatch(/Docker.*ENOENT/s);
    expect(res.text).not.toContain("No active features");
    expect(res.code).toBe(1);
  });
});
