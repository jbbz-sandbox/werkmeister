/** A legacy `jira:` section in the global config: `machine config` moves it to project main. */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as YAML from "yaml";
import { isolateHome, restoreHome } from "./helpers/sandbox_home.js";

// The config command projects onto ~/.zshenv and the Claude Desktop config;
// stub both so this unit test never touches the real ones.
vi.mock("werkmeister-core/global_config", async (importOriginal) => {
  const actual = await importOriginal<typeof import("werkmeister-core/global_config")>();
  return { ...actual, ensureZshenvSources: () => false, patchDesktopConfig: () => false };
});

import * as gc from "werkmeister-core/global_config";
import { run as runConfig } from "../../commands/config.js";

const FILLED = {
  base_url: "https://example.atlassian.net/",
  email: "dev@example.com",
  api_token: "real-token",
};

let tmp: string;
let cfgFile: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jira-cfg-"));
  cfgFile = path.join(tmp, "config.yaml");
  process.env.WERKMEISTER_CONFIG_FILE = cfgFile;
  isolateHome(tmp);
});
afterEach(() => {
  restoreHome();
  delete process.env.WERKMEISTER_CONFIG_FILE;
  fs.rmSync(tmp, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("save", () => {
  it("save() keeps config.yaml owner-only", () => {
    fs.writeFileSync(cfgFile, "version: 1\n"); // pre-existing 0644 file
    gc.save({ version: 1, jira: FILLED });
    expect(fs.statSync(cfgFile).mode & 0o777).toBe(0o600);
  });
});

describe("sandbox config rewrite", () => {
  it("moves a hand-pasted jira section to project main", async () => {
    const repos = path.join(tmp, "repos");
    fs.mkdirSync(repos);
    gc.save({ version: 1, paths: { repos_root: repos }, jira: FILLED });
    vi.spyOn(console, "log").mockImplementation(() => {});

    await runConfig({ repos_root: repos, workspaces_root: repos, show: false, check: false });

    // Per-project trackers: the site and email go to project main, the token to the site's name.
    const saved = YAML.parse(fs.readFileSync(cfgFile, "utf8"));
    expect(saved.jira).toBeUndefined();
    expect(saved.projects.main.tracker).toEqual({
      id: "jira",
      site: "https://example.atlassian.net",
      email: FILLED.email,
    });
    expect(gc.secretValue("JIRA_API_TOKEN_EXAMPLE_ATLASSIAN_NET")).toBe(FILLED.api_token);
  });

  it("preserves a hand-written projects section (SW-104)", async () => {
    const repos = path.join(tmp, "repos");
    fs.mkdirSync(repos);
    const projects = { acme: { tracker: { id: "github", org: "acme" }, default: true } };
    gc.save({ version: 1, paths: { repos_root: repos }, projects });
    vi.spyOn(console, "log").mockImplementation(() => {});

    await runConfig({ repos_root: repos, workspaces_root: repos, show: false, check: false });

    expect(YAML.parse(fs.readFileSync(cfgFile, "utf8")).projects).toEqual(projects);
  });
});
