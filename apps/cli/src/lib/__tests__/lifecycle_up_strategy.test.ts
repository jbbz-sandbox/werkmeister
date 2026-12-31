/**
 * `up` used to re-install the JIT hooks into every workspace, including an ICM
 * one (docs/superpowers/specs/2026-09-27-context-strategy-interface.md at 66703fc). It
 * now calls the workspace's strategy's refresh.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMPOSE_FILE, LEGACY_COMPOSE_FILE } from "werkmeister-core/compose_file";
import {
  AGENT_STATE_EVENTS,
  buildAgentStateEntry,
  buildPreToolUseGateEntry,
  buildPrGuardEntry,
  buildSessionStartEntry,
  ICM_SESSION_START_COMMAND,
  SESSION_START_COMMAND,
  workspaceAllowRules,
  workspaceDenyRules,
} from "werkmeister-core/hooks_gen";
import type { Reporter } from "werkmeister-core/reporter";
import { withReporter } from "werkmeister-core/reporter";

vi.mock("werkmeister-core/caddy", () => ({
  ensureSharedNetwork: () => true,
  isCaddyRunning: () => true,
  reloadCaddy: async () => {},
  startCaddy: vi.fn(),
}));
vi.mock("werkmeister-core/compose", () => ({ composeUp: () => true }));
vi.mock("werkmeister-core/config", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loadPorts: () => ({}),
  loadServices: () => ({}),
}));
vi.mock("werkmeister-core/feature_routing", () => ({
  loadFeatureRouters: () => ({}),
  ingressHostnames: () => [],
  warnUnresolvedHosts: async () => [],
}));
vi.mock("werkmeister-core/generate", () => ({
  generateCaddyfile: async () => {},
  generateSupergraphConfig: () => null,
  isFeatureComposeStale: () => false,
  loadWorkspaceEnvVars: () => ({}),
  onDemandServices: () => [],
  refreshWorkspaceContext: () => false,
  routesWritten: async () => true,
  writeServiceSecretEnvs: () => {},
}));
vi.mock("werkmeister-core/k8s", () => ({ ensurePortForwardsHealthy: () => "healthy" }));
vi.mock("werkmeister-core/secrets", () => ({
  getSecretsPath: () => "/nonexistent/secrets.yaml",
  loadSecrets: () => ({}),
  resolveSecrets: () => ({ byService: {}, missing: [] }),
}));
vi.mock("werkmeister-core/slots", () => ({
  requireLeasedSlot: async () => 3,
  getPortRange: () => [3300, 3399],
  getServicePort: () => 3300,
}));

import { up } from "werkmeister-core/lifecycle";

const quiet: Reporter = { passthrough: false, emit: () => {} };
let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "up-strategy-"));
  // up() takes a start lock and writes the scheduler queue under ~/.werkmeister; CI runs with the real HOME (SW-1131).
  vi.stubEnv("HOME", path.join(root, "home"));
  fs.writeFileSync(path.join(root, COMPOSE_FILE), "services: {}\n");
  fs.writeFileSync(path.join(root, ".env"), "WERKMEISTER_SLOT=3\nSERVICES=\n");
  fs.mkdirSync(path.join(root, ".werkmeister"));
  fs.writeFileSync(path.join(root, ".werkmeister", "workspace.yml"), "context_strategy: icm\n");
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

/** `hooks` plus the agent-state entry `up` adds on each of its events (SW-46). */
const withAgentState = (hooks: Record<string, unknown[]>) => {
  const out = { ...hooks };
  for (const event of AGENT_STATE_EVENTS)
    out[event] = [...(out[event] ?? []), buildAgentStateEntry()];
  return out;
};

// SW-1535: the standards gate, its session-start reset, and the PR guard.
const ICM_HOOKS = {
  SessionStart: [buildSessionStartEntry(ICM_SESSION_START_COMMAND)],
  PreToolUse: [buildPreToolUseGateEntry(), buildPrGuardEntry()],
};

describe("lifecycle.up in an icm workspace", () => {
  it("installs icm's hooks and the allow rules", async () => {
    await withReporter(quiet, () => up("demo", root));
    const settings = JSON.parse(
      fs.readFileSync(path.join(root, ".claude", "settings.json"), "utf8"),
    );
    expect(settings).toEqual({
      hooks: withAgentState(ICM_HOOKS),
      permissions: { allow: workspaceAllowRules(root), deny: workspaceDenyRules(root) },
    });
  });

  it("renames a legacy compose file before bringing the stack up", async () => {
    fs.renameSync(path.join(root, COMPOSE_FILE), path.join(root, LEGACY_COMPOSE_FILE));
    await withReporter(quiet, () => up("demo", root));
    expect(fs.existsSync(path.join(root, COMPOSE_FILE))).toBe(true);
    expect(fs.existsSync(path.join(root, LEGACY_COMPOSE_FILE))).toBe(false);
  });

  it("heals a workspace a pre-strategy up polluted", async () => {
    const hand = { hooks: [{ type: "command", command: "echo mine" }] };
    fs.mkdirSync(path.join(root, ".claude"));
    fs.writeFileSync(
      path.join(root, ".claude", "settings.json"),
      JSON.stringify({
        hooks: {
          SessionStart: [hand, { hooks: [{ type: "command", command: SESSION_START_COMMAND }] }],
        },
      }),
    );
    await withReporter(quiet, () => up("demo", root));
    const settings = JSON.parse(
      fs.readFileSync(path.join(root, ".claude", "settings.json"), "utf8"),
    );
    expect(settings).toEqual({
      hooks: withAgentState({
        ...ICM_HOOKS,
        SessionStart: [hand, ...ICM_HOOKS.SessionStart],
      }),
      permissions: { allow: workspaceAllowRules(root), deny: workspaceDenyRules(root) },
    });
  });
});
