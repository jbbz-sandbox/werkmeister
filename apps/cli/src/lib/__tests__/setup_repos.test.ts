/**
 * SW-1579: section 4 of `machine setup` asks which checked-out repos this machine develops and
 * hands the answer to runSetup. runSetup and the config writers are stubbed; HOME, the config and
 * the repos root are temp folders, so nothing reaches the real ~/.werkmeister.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RunSetupOptions } from "werkmeister-core/machine_setup";

const ran: RunSetupOptions[] = [];
vi.mock("werkmeister-core/machine_setup", async (orig) => ({
  ...(await orig<object>()),
  checkPrerequisites: () => [],
  runSetup: async (options: RunSetupOptions) => {
    ran.push(options);
    return [];
  },
}));
vi.mock("werkmeister-core/global_config", async (orig) => ({
  ...(await orig<object>()),
  save: () => "",
  writeEnvSh: () => "",
  ensureZshenvSources: () => false,
  ensureZshrcCompletion: () => false,
  patchDesktopConfig: () => false,
}));
vi.mock("werkmeister-core/sdk", async (orig) => ({
  ...(await orig<object>()),
  getKubeContext: async () => ({ context: "orbstack", env: "other" }),
}));
const asked: { label: string; ticked: string; choices?: string[] | null }[] = [];
let answer = "";
let cloneDemo = false;
vi.mock("../wizard.js", async (orig) => ({
  ...(await orig<object>()),
  confirm: async (q: string, dflt: boolean) =>
    q.includes("demo apps") ? cloneDemo : q.includes("Add a project?") ? false : dflt,
  runWizard: async (
    specs: { key: string }[],
    out: Record<string, string>,
    dflt: (s: { key: string }) => string,
  ) => {
    for (const s of specs) out[s.key] = dflt(s);
  },
  prompt: async (_label: string, dflt = "") => dflt,
  promptOne: async (field: { label: string; choices?: string[] | null }, ticked: string) => {
    asked.push({ label: field.label, ticked, choices: field.choices });
    return answer;
  },
}));

import { run } from "../../commands/setup.js";
import { isolateHome, restoreHome } from "./helpers/sandbox_home.js";

const tty = process.stdin.isTTY;
const realPath = process.env.PATH;
let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "setup-repos-"));
  const write = (rel: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(home, rel)), { recursive: true });
    fs.writeFileSync(path.join(home, rel), text);
  };
  write(".werkmeister/config.yaml", `version: 1\npaths:\n  repos_root: ${home}/repos\n`);
  write(".werkmeister/services.local.yaml", "disabled_fragments: [web]\n");
  write("repos/api/.werkmeister/services.yaml", "services:\n  api: {}\n");
  write("repos/web/.werkmeister/services.yaml", "services:\n  web: {}\n");
  isolateHome(home);
  // No real CLI: gh can still write its state under HOME after it exits, which fails the rmSync below.
  process.env.PATH = path.join(home, "no-bin");
  process.env.WERKMEISTER_CONFIG_FILE = path.join(home, ".werkmeister", "config.yaml");
  process.stdin.isTTY = true;
  ran.length = 0;
  asked.length = 0;
  cloneDemo = false;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(process, "exit").mockImplementation((() => {
    throw new Error("exit");
  }) as never);
});
afterEach(() => {
  process.stdin.isTTY = tty;
  process.env.PATH = realPath;
  restoreHome();
  delete process.env.WERKMEISTER_CONFIG_FILE;
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

const reposAsk = () => asked.filter((a) => a.label.startsWith("Repos this machine develops"));

it("offers every checked-out repo, ticks the ones that are on, and passes on what was unticked", async () => {
  answer = "web";
  await run({});
  expect(reposAsk()).toMatchObject([{ ticked: "api", choices: ["api", "web"] }]);
  expect(ran[0].registry?.repos).toEqual({ shown: ["api", "web"], off: ["api"] });
});

it("unticking every repo turns them all off", async () => {
  answer = "";
  await run({});
  expect(ran[0].registry?.repos).toEqual({ shown: ["api", "web"], off: ["api", "web"] });
});

it("cloning the demo apps turns demo-services on", async () => {
  answer = "api";
  cloneDemo = true;
  await run({});
  expect(ran[0].registry?.repos).toEqual({
    shown: ["api", "web", "demo-services"],
    off: ["web"],
  });
});

it("--yes and --check don't ask, and leave the machine's list alone", async () => {
  for (const args of [{ yes: true }, { check: true }]) {
    // --check exits 1 on this bare temp machine, after runSetup.
    await run(args).catch((e: Error) => expect(e.message).toBe("exit"));
    expect(ran.at(-1)?.registry?.repos).toBeUndefined();
  }
  expect(ran).toHaveLength(2);
  expect(reposAsk()).toEqual([]);
});
