/** SW-1386: `machine config` with a setting on a config.yaml that doesn't parse changes nothing. */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Never the real ~/.zshenv or the Desktop config.
vi.mock("werkmeister-core/global_config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("werkmeister-core/global_config")>();
  return { ...actual, ensureZshenvSources: () => false, patchDesktopConfig: () => false };
});

// Setup's prerequisites probe the machine, and runSetup changes it (daemon, registry, repos):
// if the guard ever regresses, this fails loudly instead of running them.
vi.mock("werkmeister-core/machine_setup", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  checkPrerequisites: () => [],
  runSetup: async () => {
    throw new Error("runSetup reached: the config.yaml guard did not stop setup");
  },
}));
const asked: string[] = [];
vi.mock("../wizard.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  confirm: async (q: string, dflt: boolean) => {
    asked.push(q);
    return dflt;
  },
}));

import { run } from "../../commands/config.js";
import { run as setup } from "../../commands/setup.js";

const BROKEN = "paths: [unclosed\ningress:\n  local_domain: keep.me.test\n";
let dir: string;
let cfgFile: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.homedir(), ".werkmeister-unparseable-"));
  cfgFile = path.join(dir, "config.yaml");
  process.env.WERKMEISTER_CONFIG_FILE = cfgFile;
  fs.writeFileSync(cfgFile, BROKEN);
});
afterEach(() => {
  delete process.env.WERKMEISTER_CONFIG_FILE;
  fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

it("machine config --repos-root on a broken config.yaml refuses and leaves every file alone", async () => {
  expect(cfgFile.startsWith(os.homedir() + path.sep)).toBe(true);
  vi.spyOn(console, "log").mockImplementation(() => {});
  await expect(run({ repos_root: dir, workspaces_root: dir })).rejects.toThrow(
    /^Could not read config\.yaml, nothing changed: /,
  );
  expect(fs.readFileSync(cfgFile, "utf8")).toBe(BROKEN);
  expect(fs.readdirSync(dir)).toEqual(["config.yaml"]); // no env.sh, no secrets.env
});

it("machine setup on a broken config.yaml refuses before its first question", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  await expect(setup({ yes: true })).rejects.toThrow(
    /^Could not read config\.yaml, nothing changed: /,
  );
  expect(asked).toEqual([]);
  expect(fs.readFileSync(cfgFile, "utf8")).toBe(BROKEN);
  expect(fs.readdirSync(dir)).toEqual(["config.yaml"]);
});
