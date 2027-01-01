import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TEMP_HOME_SCRIPT } from "werkmeister-core/temp_home";

// The wrapper's own list, which temp-home-path-overrides.test.mjs checks against core's source (SW-1408).
const overrides = (/^unset (WERKMEISTER_CONFIG_FILE .*)$/m.exec(TEMP_HOME_SCRIPT)?.[1] ?? "").split(
  " ",
);
// A URL, so tsc doesn't pull a file outside src into the program.
const config = new URL("../../vitest.config.ts", import.meta.url).href;

let home: string;
beforeEach(() => {
  vi.resetModules();
  home = fs.mkdtempSync(path.join(os.tmpdir(), "inherited-paths-"));
  vi.stubEnv("HOME", home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

it("SW-1705: the suite's config drops every path override the shell exports", async () => {
  expect(overrides).toContain("WERKMEISTER_SERVICES_YAML");
  for (const v of overrides) vi.stubEnv(v, `/caller/${v}`);
  await import(config);
  expect(overrides.filter((v) => process.env[v] !== undefined)).toEqual([]);
});

it("SW-1705: a run started without `pnpm test` refuses a HOME with the real ~/.werkmeister too", async () => {
  fs.mkdirSync(path.join(home, ".werkmeister"));
  await expect(import(config)).rejects.toThrow(/require-temp-home/);
});
