/**
 * SW-1423: when the Docker Engine client can't load or can't reach the daemon,
 * `feature down --all-features` fails with that error and its cause, instead of
 * "No active features to stop."
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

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

const PORTS = path.resolve(
  fileURLToPath(import.meta.url),
  "../../../lib/__tests__/fixtures/ports.yaml",
);

let home: string;
let realHome: string | undefined;
let out: string[];
beforeEach(() => {
  realHome = process.env.HOME;
  home = fs.mkdtempSync(path.join(os.tmpdir(), "down-engine-"));
  fs.mkdirSync(path.join(home, ".werkmeister"));
  fs.writeFileSync(path.join(home, ".werkmeister", "config.yaml"), "version: 1\n");
  fs.writeFileSync(path.join(home, ".werkmeister", "services.yaml"), "services: {}\n");
  fs.copyFileSync(PORTS, path.join(home, ".werkmeister", "ports.yaml"));
  process.env.HOME = home;
  // Its own dead socket, not only vitest.config's: a run that reached the host daemon would stop real features.
  vi.stubEnv("DOCKER_HOST", `unix://${path.join(home, "docker.sock")}`);
  out = [];
  for (const stream of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, stream).mockImplementation((...a: unknown[]) => {
      out.push(a.join(" "));
    });
  }
  loader.fail = null;
  // docker.ts keeps one client per module: a fresh module per case loads it again.
  vi.resetModules();
});
afterEach(() => {
  process.env.HOME = realHome;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

describe("feature down --all-features with no Engine client (SW-1423)", () => {
  it("fails with the loader's error when dockerode won't load", async () => {
    loader.fail = Object.assign(new Error("Cannot find module 'docker-modem'"), {
      code: "MODULE_NOT_FOUND",
    });
    const { run } = await import("../down.js");
    await expect(run({ all_features: true })).rejects.toThrow(
      /Docker.*Cannot find module 'docker-modem'/s,
    );
    expect(out.join("\n")).not.toContain("No active features");
  });

  it("fails with the connect error when the daemon socket is missing", async () => {
    const { run } = await import("../down.js");
    await expect(run({ all_features: true })).rejects.toThrow(/Docker.*ENOENT/s);
    expect(out.join("\n")).not.toContain("No active features");
  });
});
