/**
 * SW-1477: `up` rewrote werkmeister-context.md only when the slot moved or compose.yml
 * was missing, so after `ingress.local_domain` changed the file kept naming the old
 * host while `up` served the new one. The ingress config and the context writer run
 * for real; the rest of `up` is mocked as in lifecycle_up_stale_compose.test.ts.
 */

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateWorkspaceCompose } from "werkmeister-core/generate";
import type { Reporter } from "werkmeister-core/reporter";
import { withReporter } from "werkmeister-core/reporter";

vi.mock("werkmeister-core/caddy", () => ({
  ensureSharedNetwork: () => true,
  isCaddyRunning: () => true,
  reloadCaddy: async () => {},
  startCaddy: vi.fn(),
}));
vi.mock("werkmeister-core/config", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loadPorts: () => ({ slots: { start: 11000, size: 20 } }),
  loadServices: () => ({
    frontend: { type: "web", repo: "demo-repo", path: "apps/frontend", feature_router: {} },
  }),
  loadSetupServices: () => ({}),
  // The workspace's repo owns frontend, so the context file lists its routed host.
  loadReposConfig: () => ({ "demo-repo": { services: ["frontend"] } }),
}));
vi.mock("werkmeister-core/feature_routing", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  warnUnresolvedHosts: async () => [],
}));
vi.mock("werkmeister-core/generate", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  generateCaddyfile: async () => {},
  generateSupergraphConfig: () => null,
  writeServiceSecretEnvs: () => {},
}));
vi.mock("werkmeister-core/k8s", () => ({ ensurePortForwardsHealthy: () => "healthy" }));
vi.mock("werkmeister-core/secrets", () => ({
  getSecretsPath: () => "/nonexistent/secrets.yaml",
  loadSecrets: () => ({}),
  resolveSecrets: () => ({ byService: {}, missing: [] }),
}));
vi.mock("werkmeister-core/slots", () => ({
  allocateSlot: async () => 3,
  requireLeasedSlot: async () => 3,
  getPortRange: () => [3300, 3399],
  getServicePort: () => 3300,
}));

import { up } from "werkmeister-core/lifecycle";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const quiet: Reporter = { passthrough: false, emit: () => {} };
let base: string;
let root: string;
let contextFile: string;
const savedConfigFile = process.env.WERKMEISTER_CONFIG_FILE;

const setDomain = (domain: string) =>
  fs.writeFileSync(
    process.env.WERKMEISTER_CONFIG_FILE as string,
    `version: 1\ningress:\n  local_domain: ${domain}\n` +
      `paths:\n  workspaces_root: ${base}\n  repos_root: ${base}/repos\n`,
  );

beforeEach(async () => {
  process.env.WERKMEISTER_ROOT = repoRoot;
  base = fs.mkdtempSync(path.join(os.tmpdir(), "up-context-"));
  root = path.join(base, "demo");
  fs.mkdirSync(root);
  // up() writes the scheduler queue under ~/.werkmeister; CI runs with the real HOME (SW-1131).
  vi.stubEnv("HOME", path.join(root, "home"));
  process.env.WERKMEISTER_CONFIG_FILE = path.join(root, "config.yaml");
  setDomain("old.example.test");
  fs.writeFileSync(path.join(root, ".env"), "WERKMEISTER_SLOT=3\nSERVICES=\n");
  fs.mkdirSync(path.join(root, ".werkmeister"));
  fs.writeFileSync(path.join(root, ".werkmeister", "workspace.yml"), "context_strategy: icm\n");
  fs.mkdirSync(path.join(root, "demo-repo", ".git"), { recursive: true });
  contextFile = path.join(root, ".werkmeister", "werkmeister-context.md");
  // What `workspace init` leaves: compose.yml and the context file, under the old domain.
  await withReporter(quiet, () =>
    generateWorkspaceCompose("demo", "", root, "", ["demo-repo"], "werkmeister workspace init", 3),
  );
  expect(fs.readFileSync(contextFile, "utf8")).toContain("https://frontend.old.example.test/");
});
afterEach(() => {
  vi.unstubAllEnvs();
  if (savedConfigFile === undefined) delete process.env.WERKMEISTER_CONFIG_FILE;
  else process.env.WERKMEISTER_CONFIG_FILE = savedConfigFile;
  fs.rmSync(base, { recursive: true, force: true });
});

describe("lifecycle.up after ingress.local_domain changes", () => {
  it("rewrites werkmeister-context.md to name the host it now serves", async () => {
    setDomain("new.example.test");
    await withReporter(quiet, () => up("demo", root));
    // Written in this test's temp workspace, never a real one.
    expect(contextFile.startsWith(os.tmpdir())).toBe(true);
    const text = fs.readFileSync(contextFile, "utf8");
    expect(text).toContain("https://frontend.new.example.test/");
    expect(text).not.toContain("old.example.test");
  });

  it("commits the rewrite on the record branch, so up leaves it clean", async () => {
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
    for (const k of ["AUTHOR", "COMMITTER"]) {
      vi.stubEnv(`GIT_${k}_NAME`, "t");
      vi.stubEnv(`GIT_${k}_EMAIL`, "t@example.test");
    }
    // Record commits run only in the workspace's own worktree (SW-1731). `worktree add` takes no folder with
    // files in it, so add an empty one and move its `.git` here.
    const record = path.join(base, "repos", "record");
    const empty = path.join(base, "empty", path.basename(root));
    const own = `${os.userInfo().username}/${path.basename(root)}`;
    git("init", "-q", record);
    git("-C", record, "commit", "-q", "--allow-empty", "-m", "base");
    git("-C", record, "worktree", "add", "-q", "-b", own, empty);
    fs.renameSync(path.join(empty, ".git"), path.join(root, ".git"));
    git("-C", record, "worktree", "repair", root);
    git("add", ".werkmeister/werkmeister-context.md");
    git("commit", "-qm", "init");
    setDomain("new.example.test");
    await withReporter(quiet, () => up("demo", root));
    expect(git("status", "--porcelain", "--", ".werkmeister/werkmeister-context.md")).toBe("");
    expect(git("log", "-1", "--format=%s")).toContain("refresh werkmeister-context.md");
  });

  it("writes a missing context file", async () => {
    fs.rmSync(contextFile);
    await withReporter(quiet, () => up("demo", root));
    expect(fs.readFileSync(contextFile, "utf8")).toContain("https://frontend.old.example.test/");
  });

  it("leaves a current context file alone", async () => {
    const before = fs.readFileSync(contextFile, "utf8");
    const mtime = fs.statSync(contextFile).mtimeMs;
    await withReporter(quiet, () => up("demo", root));
    expect(fs.statSync(contextFile).mtimeMs).toBe(mtime);
    expect(fs.readFileSync(contextFile, "utf8")).toBe(before);
  });
});
