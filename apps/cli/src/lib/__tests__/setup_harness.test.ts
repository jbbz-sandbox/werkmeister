/**
 * SW-1539: `machine setup` asks for the machine's default harness only where Claude, the built-in
 * default, can't work. runSetup and the config writers are stubbed, and HOME and the config are
 * temp folders, so nothing reaches the real ~/.werkmeister.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type LogEvent, withReporter } from "werkmeister-core/reporter";

let found: string[] = [];
vi.mock("werkmeister-core/machine_setup", async (orig) => ({
  ...(await orig<object>()),
  checkPrerequisites: () => [],
  installedHarnesses: () => found,
  runSetup: async () => [],
}));
const saved: Record<string, unknown>[] = [];
vi.mock("werkmeister-core/global_config", async (orig) => ({
  ...(await orig<object>()),
  save: (cfg: Record<string, unknown>) => {
    saved.push(cfg);
    return "";
  },
  writeEnvSh: () => "",
  ensureZshenvSources: () => false,
  ensureZshrcCompletion: () => false,
  patchDesktopConfig: () => false,
}));
vi.mock("werkmeister-core/sdk", async (orig) => ({
  ...(await orig<object>()),
  getKubeContext: async () => ({ context: null, env: "other" }),
}));
const asked: { choices?: string[]; dflt: string }[] = [];
let pick: string | null = null;
let pattern = "";
vi.mock("../wizard.js", async (orig) => ({
  ...(await orig<object>()),
  confirm: async (q: string, dflt: boolean) => (q.includes("Add a project?") ? false : dflt),
  runWizard: async (
    specs: { key: string; pattern?: string; choicesFn?: () => string[] }[],
    out: Record<string, string>,
    dflt: (s: { key: string }) => string,
  ) => {
    for (const s of specs) {
      out[s.key] = dflt(s);
      if (s.key !== "harness") continue;
      pattern = s.pattern ?? "";
      asked.push({ choices: s.choicesFn?.(), dflt: dflt(s) });
      if (pick) out.harness = pick;
    }
  },
  prompt: async (_label: string, dflt = "") => dflt,
  promptOne: async (_field: unknown, dflt: string) => dflt,
}));

import { run } from "../../commands/setup.js";
import { isolateHome, restoreHome } from "./helpers/sandbox_home.js";

const tty = process.stdin.isTTY;
const realPath = process.env.PATH;
let home: string;
let config: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "setup-harness-"));
  config = path.join(home, ".werkmeister", "config.yaml");
  fs.mkdirSync(path.dirname(config));
  fs.writeFileSync(config, "version: 1\n");
  isolateHome(home);
  // No real CLI: gh can still write its state under HOME after it exits, which fails the rmSync below.
  process.env.PATH = path.join(home, "no-bin");
  process.env.WERKMEISTER_CONFIG_FILE = config;
  process.stdin.isTTY = true;
  saved.length = 0;
  asked.length = 0;
  pick = null;
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  process.stdin.isTTY = tty;
  process.env.PATH = realPath;
  restoreHome();
  delete process.env.WERKMEISTER_CONFIG_FILE;
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

it("without Claude it offers the harnesses found, then claude, and saves the answer", async () => {
  found = ["opencode", "codex"];
  await run({});
  expect(asked).toEqual([{ choices: ["opencode", "codex", "claude"], dflt: "opencode" }]);
  expect(saved.at(-1)?.harness).toBe("opencode");
});

it("saves claude too, so the question is asked once", async () => {
  found = ["codex"];
  pick = "claude";
  await run({});
  expect(saved.at(-1)?.harness).toBe("claude");
});

it("refuses a typed name that only starts like a harness", async () => {
  found = ["codex"];
  await run({});
  // As promptOne checks it: it anchors the start only.
  const accepts = (typed: string) => new RegExp(`^(?:${pattern})`).test(typed);
  expect(["codex", "claude", "codex-cli", "opencode"].filter(accepts)).toEqual(["codex", "claude"]);
});

it("doesn't ask when Claude is installed, or when a harness is already set", async () => {
  found = ["claude", "codex"];
  await run({});
  expect(saved.at(-1)).not.toHaveProperty("harness");
  found = ["codex"];
  fs.writeFileSync(config, "version: 1\nharness: opencode\n");
  await run({});
  expect(saved.at(-1)?.harness).toBe("opencode");
  expect(asked).toEqual([]);
});

it("--yes saves nothing and says which line to add", async () => {
  found = ["codex"];
  const events: LogEvent[] = [];
  const reporter = { emit: (e: LogEvent) => void events.push(e), passthrough: false };
  await withReporter(reporter, () => run({ yes: true }));
  expect(asked).toEqual([]);
  expect(saved.at(-1)).not.toHaveProperty("harness");
  const said = events.flatMap((e) => (e.level === "info" ? [e.msg] : [])).join("\n");
  expect(said).toContain("set `harness: codex` in ~/.werkmeister/config.yaml");
});
