/**
 * The `sandbox setup` steps that write to (or probe) the machine.
 *
 * Every step here is designed to be safe to re-run, and that is mostly what
 * these tests pin: seeding must never clobber a hand-edited registry, and the
 * optional steps must not fail a setup run just by being unconfigured.
 *
 * All subprocess boundaries are injected, so nothing shells out to brew,
 * openssl or sudo.
 */

import { spawnSync } from "node:child_process";
import fsModule, * as fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkPrerequisites,
  createWorkspaceRepo,
  DEMO_SERVICES_REPO,
  DEMO_SERVICES_REPO_URL,
  defaultWorkspaceRepo,
  githubOwners,
  installedHarnesses,
  LEGACY_PLUGIN,
  NEW_WORKSPACE_REPO,
  OLD_RECORD_CLONE,
  OPTIONAL_PLUGINS,
  originSlug,
  type PluginSpec,
  REQUIRED_PLUGINS,
  type Runner,
  resolveCertScript,
  retireLegacyPlugin,
  runSetup,
  type Step,
  syncClaudeStandardsDir,
  syncEditorSchemas,
  syncIngressCerts,
  syncOptionalPlugin,
  syncPathDirs,
  syncPlaywright,
  syncPlugin,
  syncRegistryConfigs,
  syncRepo,
  syncTelepresence,
  syncVscodeExtension,
  vscodeExtensionState,
  workspaceRepoChoices,
  workspaceRepoProblems,
  workspaceRepoUrl,
} from "werkmeister-core/machine_setup";
import { ROOT_BEGIN, ROOT_END, syncRootWorkspace } from "werkmeister-core/root_workspace";
import {
  REGISTRY_DEFAULTS,
  renderSecretsEnv,
  renderServicesLocalYaml,
} from "werkmeister-core/scaffold";
import { resolveSecrets } from "werkmeister-core/secrets";
import { downloadUrl, releaseAsset } from "werkmeister-core/telepresence";
import { PLAYWRIGHT_VERSION } from "werkmeister-core/test_run";
import { parse as parseYaml } from "yaml";
import {
  isolateHome,
  restoreHome,
  type SandboxHome,
  useSandboxHome,
} from "./helpers/sandbox_home.js";

let home: SandboxHome;

beforeEach(() => {
  home = useSandboxHome({ fixtures: [] });
  // SW-614: --check probes the daemon's address; a dead one keeps it off the host's :3002.
  vi.stubEnv("WERKMEISTER_HOST", "http://127.0.0.1:1");
});
afterEach(() => {
  home.cleanup();
  vi.unstubAllEnvs();
});

const detail = (steps: Step[], label: string): string =>
  steps.find((s) => s.label === label)?.detail ?? "";

/** A runner returning canned [code, output] per command prefix. */
function fakeRunner(table: Record<string, [number, string]>): Runner & { calls: string[][] } {
  const calls: string[][] = [];
  const runner = ((cmd: string[]) => {
    calls.push(cmd);
    for (const [prefix, result] of Object.entries(table)) {
      if (cmd.join(" ").startsWith(prefix)) return result;
    }
    return [127, "command not found"] as [number, string];
  }) as Runner & { calls: string[][] };
  runner.calls = calls;
  return runner;
}

describe("syncRegistryConfigs", () => {
  it("creates every registry file on a fresh machine — services.yaml is generated elsewhere", () => {
    const steps = syncRegistryConfigs(false, { legacyDir: null });
    expect(steps.every((s) => s.ok)).toBe(true);
    for (const name of ["services.local.yaml", "ports.yaml", "model-pricing.yaml", "secrets.env"]) {
      expect(fs.existsSync(path.join(home.dir, name)), `${name} not created`).toBe(true);
    }
    expect(fs.existsSync(path.join(home.dir, "services.yaml"))).toBe(false);
  });

  it("never overwrites an existing file — hand edits survive a re-run", () => {
    home.write("services.local.yaml", "k8s_context: hand-edited\n");
    const steps = syncRegistryConfigs(false, { legacyDir: null, k8sContext: "orbstack" });
    expect(fs.readFileSync(path.join(home.dir, "services.local.yaml"), "utf8")).toContain(
      "hand-edited",
    );
    expect(detail(steps, "config services.local.yaml")).toContain("present");
  });

  it("writes the wizard's k8s_context into a fresh services.local.yaml", () => {
    syncRegistryConfigs(false, { legacyDir: null, k8sContext: "kind-dev" });
    expect(fs.readFileSync(path.join(home.dir, "services.local.yaml"), "utf8")).toContain(
      "k8s_context: kind-dev",
    );
  });

  it("migrates a legacy infra/config checkout instead of scaffolding", () => {
    const legacy = fs.mkdtempSync(path.join(os.tmpdir(), "legacy-"));
    fs.writeFileSync(path.join(legacy, "ports.yaml"), "feature_slots:\n  count: 3\n");
    try {
      const steps = syncRegistryConfigs(false, { legacyDir: legacy });
      expect(detail(steps, "config ports.yaml")).toContain("migrated");
      expect(fs.readFileSync(path.join(home.dir, "ports.yaml"), "utf8")).toContain("count: 3");
      // Copied, not moved — the old checkout may still need it.
      expect(fs.existsSync(path.join(legacy, "ports.yaml"))).toBe(true);
    } finally {
      fs.rmSync(legacy, { recursive: true, force: true });
    }
  });

  it("writes nothing in check mode and reports the missing files", () => {
    const steps = syncRegistryConfigs(true, { legacyDir: null });
    expect(fs.existsSync(path.join(home.dir, "services.local.yaml"))).toBe(false);
    expect(steps.find((s) => s.label === "config services.local.yaml")?.ok).toBe(false);
    // secrets.env is a convenience, not a prerequisite — absence is not failure.
    expect(steps.find((s) => s.label === "config secrets.env")?.ok).toBe(true);
  });

  it("seeds secrets.env owner-only — it holds live credentials once filled in", () => {
    syncRegistryConfigs(false, { legacyDir: null });
    const mode = fs.statSync(path.join(home.dir, "secrets.env")).mode & 0o777;
    expect(mode).toBe(0o600);
  });
});

describe("scaffold content", () => {
  it("seeds an empty secrets template -- required keys come from each service's own secrets: list", () => {
    const text = renderSecretsEnv();
    expect(text).not.toMatch(/^[A-Z_]+=/m);
  });

  it("ships every archetype the self-host and demo fragments reference", () => {
    expect(Object.keys(REGISTRY_DEFAULTS.archetypes)).toEqual([
      "node-web",
      "react-19",
      "node-service",
      "node-tool",
      "mcp-client",
    ]);
    expect(Object.keys(REGISTRY_DEFAULTS.mcp_servers)).toEqual([
      "context7",
      "chrome-devtools-react",
      "werkmeister",
    ]);
  });

  it("ships react-19 as node-web plus the react-19 standard and its skill (SW-1428)", () => {
    const { "node-web": web, "react-19": react } = REGISTRY_DEFAULTS.archetypes;
    expect(react.standards).toEqual([...web.standards, "react-19"]);
    expect(react.mcp_servers).toEqual(["context7"]);
    expect(react.test).toBe("npm test");
    expect(react.skills).toEqual(["vercel-react-best-practices"]);
  });

  it("renders a parseable services.local.yaml carrying only k8s_context", () => {
    const text = renderServicesLocalYaml("kind-dev");
    // Comments may show an example `services:` block; the DATA is only k8s_context.
    expect(parseYaml(text)).toEqual({ k8s_context: "kind-dev" });
  });
});

describe("resolveSecrets", () => {
  const servicesConfig = {
    backend: {},
    "web-app": { secrets: ["OAUTH_CLIENT_SECRET", "SESSION_SECRET"] },
    mobile: { secrets: ["CLERK_KEY"] },
  };

  it("requires nothing for a workspace whose services declare no secrets", () => {
    expect(resolveSecrets({ X: "1" }, servicesConfig, ["backend"])).toEqual({
      byService: { backend: {} },
      missing: [],
    });
  });

  it("reports missing/empty declared keys by both accepted names, never values", () => {
    const { missing } = resolveSecrets(
      { OAUTH_CLIENT_SECRET: "abc123", SESSION_SECRET: "  " },
      servicesConfig,
      ["backend", "web-app"],
    );
    expect(missing).toEqual(["WEB_APP__SESSION_SECRET / SESSION_SECRET"]);
  });

  it("prefers <SERVICE>__KEY, falling back to plain KEY when it is absent or empty", () => {
    const all = {
      MOBILE__CLERK_KEY: "mobile-val",
      CLERK_KEY: "shared",
      WEB_APP__OAUTH_CLIENT_SECRET: "",
    };
    const { byService } = resolveSecrets(
      { ...all, OAUTH_CLIENT_SECRET: "a", SESSION_SECRET: "n" },
      servicesConfig,
      ["web-app", "mobile"],
    );
    expect(byService.mobile).toEqual({ CLERK_KEY: "mobile-val" });
    expect(byService["web-app"]).toEqual({ OAUTH_CLIENT_SECRET: "a", SESSION_SECRET: "n" });
  });

  it("lets a workspace env_vars override beat secrets.env and satisfy a missing key", () => {
    const { byService } = resolveSecrets(
      { MOBILE__CLERK_KEY: "mobile-val" },
      servicesConfig,
      ["mobile"],
      { CLERK_KEY: "pinned" },
    );
    expect(byService.mobile).toEqual({ CLERK_KEY: "pinned" });
    expect(resolveSecrets({}, servicesConfig, ["mobile"], { CLERK_KEY: "pinned" }).missing).toEqual(
      [],
    );
  });
});

describe("syncPathDirs", () => {
  it("creates the directories the wizard just configured", () => {
    // Regression: setup prompted for these paths and then its own --check
    // reported them as drift, because nothing ever created them.
    const target = path.join(home.dir, "features");
    const steps = syncPathDirs(false, { workspaces_root: target });
    expect(steps[0].ok).toBe(true);
    expect(fs.statSync(target).isDirectory()).toBe(true);
  });

  it("creates nothing in check mode", () => {
    const target = path.join(home.dir, "features");
    const steps = syncPathDirs(true, { workspaces_root: target });
    expect(steps[0].ok).toBe(false);
    expect(fs.existsSync(target)).toBe(false);
  });

  it("fails when the path exists as a file", () => {
    const target = path.join(home.dir, "not-a-dir");
    fs.writeFileSync(target, "");
    expect(syncPathDirs(false, { repos_root: target })[0].ok).toBe(false);
  });

  it("ignores unset keys", () => {
    expect(syncPathDirs(false, {})).toEqual([]);
  });
});

describe("resolveCertScript", () => {
  it("finds the script inside the CLI package — the layout an npm install has", () => {
    // The published package is apps/cli alone: there is no monorepo above it to
    // walk up into, so bin/ has to resolve at the package root or `sandbox
    // setup` cannot issue a certificate on an installed CLI.
    const pkg = fs.mkdtempSync(path.join(os.tmpdir(), "pkg-"));
    try {
      fs.mkdirSync(path.join(pkg, "bin"), { recursive: true });
      const script = path.join(pkg, "bin", "generate-certs.sh");
      fs.writeFileSync(script, "#!/bin/bash\n");
      expect(resolveCertScript(pkg)).toBe(script);
    } finally {
      fs.rmSync(pkg, { recursive: true, force: true });
    }
  });

  it("still walks up when bin/ sits above the CLI package", () => {
    // Kept from when bin/ lived at the monorepo root: the walk-up is what makes
    // the move above backward-compatible with an older checkout.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "monorepo-"));
    try {
      fs.mkdirSync(path.join(root, "bin"), { recursive: true });
      fs.writeFileSync(path.join(root, "bin", "generate-certs.sh"), "#!/bin/bash\n");
      const cliRoot = path.join(root, "apps", "cli");
      fs.mkdirSync(cliRoot, { recursive: true });
      expect(resolveCertScript(cliRoot)).toBe(path.join(root, "bin", "generate-certs.sh"));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("returns null rather than a bogus path when there is no script", () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "noscript-"));
    try {
      expect(resolveCertScript(empty)).toBeNull();
    } finally {
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe("syncIngressCerts", () => {
  it("skips cleanly when no service is routed", () => {
    const steps = syncIngressCerts(false, { hostnames: [] }, () => 0);
    expect(steps[0].ok).toBe(true);
    expect(steps[0].detail).toContain("no routed services");
  });

  it("passes every hostname to the generator as a --domain flag", () => {
    const script = path.join(home.dir, "generate-certs.sh");
    fs.writeFileSync(script, "#!/bin/bash\n");
    let received: string[] = [];
    const steps = syncIngressCerts(
      false,
      { hostnames: ["a.local.test", "b.local.test"], scriptPath: script },
      (cmd) => {
        received = cmd;
        return 0;
      },
    );
    expect(steps[0].ok).toBe(true);
    expect(received).toContain("--domain");
    expect(received).toContain("a.local.test");
    expect(received).toContain("b.local.test");
  });

  it("suppresses the sudo-requiring steps when asked", () => {
    const script = path.join(home.dir, "generate-certs.sh");
    fs.writeFileSync(script, "#!/bin/bash\n");
    let received: string[] = [];
    syncIngressCerts(
      false,
      { hostnames: ["a.local.test"], scriptPath: script, skipSudo: true },
      (cmd) => {
        received = cmd;
        return 0;
      },
    );
    expect(received).toContain("--no-trust");
    expect(received).toContain("--no-hosts");
  });

  it("reports skipped trust and /etc/hosts as pending (⚠), not done (✓), with the command to finish", () => {
    const script = path.join(home.dir, "generate-certs.sh");
    fs.writeFileSync(script, "#!/bin/bash\n");
    const [step] = syncIngressCerts(
      false,
      { hostnames: ["a.local.test"], scriptPath: script, skipSudo: true },
      () => 0,
    );
    expect(step.ok).toBe(false);
    expect(step.detail).toContain("werkmeister machine setup");
  });

  it("fails the step when the generator errors", () => {
    const script = path.join(home.dir, "generate-certs.sh");
    fs.writeFileSync(script, "#!/bin/bash\n");
    const steps = syncIngressCerts(
      false,
      { hostnames: ["a.local.test"], scriptPath: script },
      () => 1,
    );
    expect(steps[0].ok).toBe(false);
  });
});

describe("retireLegacyPlugin", () => {
  const OLD = `${LEGACY_PLUGIN.name}@${LEGACY_PLUGIN.marketplace}`;

  /** A plugins dir holding the pre-rename install and marketplace, or nothing. */
  function pluginsDir(legacy: boolean): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plugins-"));
    fs.writeFileSync(
      path.join(dir, "known_marketplaces.json"),
      JSON.stringify(legacy ? { [LEGACY_PLUGIN.marketplace]: {} } : {}),
    );
    fs.writeFileSync(
      path.join(dir, "installed_plugins.json"),
      JSON.stringify({
        plugins: legacy ? { [OLD]: [{ version: "0.0.2", installPath: dir }] } : {},
      }),
    );
    return dir;
  }

  it("does nothing on a machine that never had the old names", () => {
    const runner = fakeRunner({});
    expect(retireLegacyPlugin(pluginsDir(false), runner, false)).toEqual([]);
    expect(runner.calls).toEqual([]);
  });

  it("uninstalls the old plugin, then removes its marketplace", () => {
    const runner = fakeRunner({ "claude plugin": [0, ""] });
    const steps = retireLegacyPlugin(pluginsDir(true), runner, false);
    expect(steps.every((step) => step.ok)).toBe(true);
    expect(runner.calls).toEqual([
      ["claude", "plugin", "uninstall", OLD],
      ["claude", "plugin", "marketplace", "remove", LEGACY_PLUGIN.marketplace],
    ]);
  });

  it("keeps the old marketplace when the uninstall fails", () => {
    const runner = fakeRunner({ "claude plugin uninstall": [1, "boom"] });
    const steps = retireLegacyPlugin(pluginsDir(true), runner, false);
    expect(steps[0].ok).toBe(false);
    expect(runner.calls).toHaveLength(1);
  });

  it("--check reports the old install and changes nothing", () => {
    const runner = fakeRunner({});
    const steps = retireLegacyPlugin(pluginsDir(true), runner, true);
    expect(steps[0].ok).toBe(false);
    expect(steps[0].detail).toContain("w9r machine setup");
    expect(runner.calls).toEqual([]);
  });

  it("is not triggered by the new plugin's own name", () => {
    expect(REQUIRED_PLUGINS.some((p) => p.name === LEGACY_PLUGIN.name)).toBe(false);
  });
});

describe("syncPlugin with the plugin loaded from a checkout (SW-237)", () => {
  const SPEC = REQUIRED_PLUGINS.find((p) => p.name === "werkmeister") as PluginSpec;
  let t: string;
  const saved = { dirs: process.env.CLAUDE_CODE_PLUGIN_DIRS, home: process.env.HOME };
  beforeEach(() => {
    t = fs.mkdtempSync(path.join(os.tmpdir(), "plugin-dirs-"));
    fs.writeFileSync(path.join(t, "known_marketplaces.json"), "{}");
    fs.writeFileSync(path.join(t, "installed_plugins.json"), JSON.stringify({ plugins: {} }));
    // setup also reads ~/.claude/settings.json: keep the real one out of the test.
    process.env.HOME = t;
  });
  afterEach(() => {
    if (saved.dirs === undefined) delete process.env.CLAUDE_CODE_PLUGIN_DIRS;
    else process.env.CLAUDE_CODE_PLUGIN_DIRS = saved.dirs;
    process.env.HOME = saved.home;
    fs.rmSync(t, { recursive: true, force: true });
  });

  it("skips the marketplace add and install when a plugin dir already holds werkmeister", () => {
    const dev = path.join(t, "checkout/plugins/werkmeister");
    fs.mkdirSync(path.join(dev, ".claude-plugin"), { recursive: true });
    fs.writeFileSync(
      path.join(dev, ".claude-plugin/plugin.json"),
      JSON.stringify({ name: "werkmeister" }),
    );
    process.env.CLAUDE_CODE_PLUGIN_DIRS = `/nowhere:${dev}`;
    const runner = fakeRunner({ claude: [0, ""] });
    const steps = syncPlugin(SPEC, t, runner, false);
    expect(runner.calls).toEqual([]);
    expect(steps).toHaveLength(1);
    expect(steps[0].ok).toBe(true);
    expect(steps[0].detail).toContain(dev);
  });

  it("adds the marketplace and installs, as before, with no plugin dir", () => {
    delete process.env.CLAUDE_CODE_PLUGIN_DIRS;
    const runner = fakeRunner({ claude: [0, ""] });
    syncPlugin(SPEC, t, runner, false);
    expect(runner.calls).toContainEqual(["claude", "plugin", "marketplace", "add", SPEC.source]);
    expect(runner.calls).toContainEqual(["claude", "plugin", "install", "werkmeister@werkmeister"]);
  });

  it("reads the plugin dir from ~/.claude/settings.json when the shell has none", () => {
    delete process.env.CLAUDE_CODE_PLUGIN_DIRS;
    const dev = path.join(t, "checkout/plugins/werkmeister");
    fs.mkdirSync(path.join(dev, ".claude-plugin"), { recursive: true });
    fs.writeFileSync(
      path.join(dev, ".claude-plugin/plugin.json"),
      JSON.stringify({ name: "werkmeister" }),
    );
    fs.mkdirSync(path.join(t, ".claude"));
    fs.writeFileSync(
      path.join(t, ".claude/settings.json"),
      JSON.stringify({ env: { CLAUDE_CODE_PLUGIN_DIRS: dev } }),
    );
    const runner = fakeRunner({ claude: [0, ""] });
    expect(syncPlugin(SPEC, t, runner, true)[0]).toMatchObject({ ok: true });
    expect(runner.calls).toEqual([]);
  });

  it("flags an installed marketplace copy that overrides the plugin dir", () => {
    const dev = path.join(t, "checkout/plugins/werkmeister");
    fs.mkdirSync(path.join(dev, ".claude-plugin"), { recursive: true });
    fs.writeFileSync(
      path.join(dev, ".claude-plugin/plugin.json"),
      JSON.stringify({ name: "werkmeister" }),
    );
    process.env.CLAUDE_CODE_PLUGIN_DIRS = dev;
    fs.writeFileSync(
      path.join(t, "installed_plugins.json"),
      JSON.stringify({
        plugins: { "werkmeister@werkmeister": [{ version: "0.70.1", installPath: t }] },
      }),
    );
    const steps = syncPlugin(SPEC, t, fakeRunner({}), true);
    expect(steps[0].ok).toBe(false);
    expect(steps[0].detail).toContain("claude plugin uninstall werkmeister@werkmeister");
  });
});

// Workspaces carry the ponytail skills themselves (w9r-ponytail), so setup offers only superpowers.
it("offers superpowers as the only optional plugin", () => {
  expect(OPTIONAL_PLUGINS.map((p) => p.name)).toEqual(["superpowers"]);
});

describe.each(["superpowers"])("syncOptionalPlugin %s", (name) => {
  it("is not a required plugin", () => {
    expect(REQUIRED_PLUGINS.some((p) => p.name === name)).toBe(false);
  });

  const SPEC = OPTIONAL_PLUGINS.find((p) => p.name === name) as (typeof OPTIONAL_PLUGINS)[number];
  const LABEL = `plugin ${name} (optional)`;

  /** A plugins dir where *spec* is registered as installed at *version*. */
  function pluginsDir(installed: boolean): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plugins-"));
    fs.writeFileSync(
      path.join(dir, "known_marketplaces.json"),
      JSON.stringify(installed ? { [SPEC.marketplace]: { source: SPEC.source } } : {}),
    );
    fs.writeFileSync(
      path.join(dir, "installed_plugins.json"),
      JSON.stringify(
        installed
          ? {
              plugins: {
                [`${SPEC.name}@${SPEC.marketplace}`]: [{ version: "1.2.3", installPath: dir }],
              },
            }
          : { plugins: {} },
      ),
    );
    return dir;
  }

  it("reports absent-and-unwanted as ok — declining must not fail --check", () => {
    const runner = fakeRunner({});
    const steps = syncOptionalPlugin(SPEC, pluginsDir(false), runner, false, false);
    expect(steps[0].ok).toBe(true);
    expect(steps[0].detail).toContain("not installed");
    expect(runner.calls).toEqual([]);
  });

  it("never installs in check mode, even when asked to", () => {
    const runner = fakeRunner({});
    syncOptionalPlugin(SPEC, pluginsDir(false), runner, true, true);
    expect(runner.calls.some((c) => c[0] === "claude")).toBe(false);
  });

  it("adds the marketplace and installs when the wizard said yes", () => {
    const runner = fakeRunner({
      "claude plugin marketplace add": [0, ""],
      "claude plugin install": [0, ""],
    });
    const steps = syncOptionalPlugin(SPEC, pluginsDir(false), runner, false, true);
    const joined = runner.calls.map((c) => c.join(" "));
    expect(joined).toContain(`claude plugin marketplace add ${SPEC.source}`);
    expect(joined).toContain(`claude plugin install ${SPEC.name}@${SPEC.marketplace}`);
    expect(steps.every((s) => s.ok)).toBe(true);
    expect(steps.every((s) => s.label === LABEL)).toBe(true);
  });

  it("keeps an already-installed plugin current even without a fresh yes", () => {
    const runner = fakeRunner({
      "claude plugin marketplace update": [0, ""],
      "claude plugin update": [0, ""],
    });
    const steps = syncOptionalPlugin(SPEC, pluginsDir(true), runner, false, false);
    expect(runner.calls.map((c) => c.join(" "))).toContain(
      `claude plugin update ${SPEC.name}@${SPEC.marketplace}`,
    );
    expect(steps.some((s) => s.detail.includes("1.2.3"))).toBe(true);
  });

  it("marks a failed install optional so it warns instead of failing the run", () => {
    const runner = fakeRunner({
      "claude plugin marketplace add": [0, ""],
      "claude plugin install": [1, "network unreachable"],
    });
    const steps = syncOptionalPlugin(SPEC, pluginsDir(false), runner, false, true);
    const failure = steps.find((s) => !s.ok) as (typeof steps)[number];
    expect(failure.optional).toBe(true);
    expect(failure.detail).toContain("network unreachable");
  });
});

describe("syncTelepresence", () => {
  const CURRENT = { "telepresence version": [0, "OSS Client: v2.30.1"] as [number, string] };
  const STALE = { "telepresence version": [0, "OSS Client: v2.19.0"] as [number, string] };
  const ABSENT = {};
  // The brew path: pinned to an Apple-silicon Mac so the run is the same on a Linux CI host.
  const MAC = { platform: "darwin" as const, arch: "arm64" };

  it("reports a current client as ok", () => {
    const steps = syncTelepresence(fakeRunner(CURRENT), false);
    expect(steps[0].ok).toBe(true);
    expect(steps[0].detail).toContain("2.30.1");
  });

  it("treats absence as ok — only `sandbox intercept` needs it", () => {
    const steps = syncTelepresence(fakeRunner(ABSENT), false);
    expect(steps[0].ok).toBe(true);
    expect(steps[0].detail).toContain("not installed");
  });

  it("fails on an installed-but-stale client, which misbehaves rather than degrades", () => {
    const steps = syncTelepresence(fakeRunner(STALE), false);
    expect(steps[0].ok).toBe(false);
    expect(steps[0].detail).toContain("2.19.0");
  });

  it("never installs in check mode, even when asked to", () => {
    const runner = fakeRunner(ABSENT);
    syncTelepresence(runner, true, { install: true, ...MAC });
    expect(runner.calls.some((c) => c[0] === "brew")).toBe(false);
  });

  it("installs via the upstream tap when asked, then verifies the result", () => {
    let installed = false;
    const runner = ((cmd: string[]) => {
      const line = cmd.join(" ");
      if (line === "telepresence version") {
        return installed ? [0, "OSS Client: v2.31.0"] : [127, "not found"];
      }
      if (line === "brew --version") return [0, "Homebrew 4.0"];
      if (line.startsWith("brew install")) {
        installed = true;
        return [0, ""];
      }
      return [127, ""];
    }) as Runner;

    const steps = syncTelepresence(runner, false, { install: true, ...MAC });
    expect(steps[0].ok).toBe(true);
    expect(steps[0].detail).toContain("2.31.0");
  });

  it("fails loudly when brew's formula is still below the minimum", () => {
    // The exact trap that made an earlier iteration reject brew outright: a tap
    // can report success and leave you on a version intercept can't use.
    const runner = ((cmd: string[]) => {
      const line = cmd.join(" ");
      if (line === "telepresence version") return [0, "OSS Client: v2.19.0"];
      if (line === "brew --version") return [0, "Homebrew 4.0"];
      if (line.startsWith("brew upgrade")) return [0, ""];
      return [127, ""];
    }) as Runner;

    const steps = syncTelepresence(runner, false, { install: true, ...MAC });
    expect(steps[0].ok).toBe(false);
    expect(steps[0].detail).toContain("still <");
  });

  it("falls back to the direct download when Homebrew is absent", () => {
    const runner = fakeRunner({ "telepresence version": [127, "not found"] });
    const steps = syncTelepresence(runner, false, { install: true, ...MAC });
    expect(steps[0].detail).toContain("Homebrew not found");
  });

  it("marks every failure optional — a broken brew must not fail machine setup", () => {
    // Regression: an unwritable Homebrew (or any environmental install failure)
    // used to make `sandbox setup` exit 1 over a prerequisite documented as
    // optional and needed only by `sandbox intercept`.
    const runner = ((cmd: string[]) => {
      const line = cmd.join(" ");
      if (line === "telepresence version") return [127, "not found"];
      if (line === "brew --version") return [0, "Homebrew 4.0"];
      if (line.startsWith("brew install")) {
        return [1, "Error: /usr/local/Homebrew is not writable.\n✔︎ JSON API"];
      }
      return [127, ""];
    }) as Runner;

    const steps = syncTelepresence(runner, false, { install: true, ...MAC });
    expect(steps[0].ok).toBe(false);
    expect(steps[0].optional).toBe(true);
    // The useful line survives; the progress-spinner noise does not.
    expect(steps[0].detail).toContain("not writable");
    expect(steps[0].detail).not.toContain("✔︎");
  });

  describe("by platform and arch", () => {
    let tpHome: string;
    beforeEach(() => {
      tpHome = fs.mkdtempSync(path.join(os.tmpdir(), "tp-home-"));
    });
    afterEach(() => fs.rmSync(tpHome, { recursive: true, force: true }));
    const target = () => path.join(tpHome, ".local", "bin", "telepresence");

    /**
     * A Linux host: curl writes the -o file; the downloaded binary answers by its path once it is
     * in place, and a bare `telepresence` answers as *onPath* says (the download, or an older copy).
     */
    function linuxRunner(opts: { curl?: [number, string]; onPath?: boolean | "older" } = {}) {
      let downloaded = false;
      const calls: string[][] = [];
      const runner = ((cmd: string[]) => {
        calls.push(cmd);
        if (cmd[0] === target())
          return fs.existsSync(target()) ? [0, "OSS Client: v2.31.0"] : [127, "not found"];
        if (cmd[0] === "telepresence") {
          if (opts.onPath === "older") return [0, "OSS Client: v2.19.0"];
          return downloaded && opts.onPath !== false
            ? [0, "OSS Client: v2.31.0"]
            : [127, "not found"];
        }
        if (cmd[0] === "curl") {
          const [rc, out] = opts.curl ?? [0, ""];
          // Like real curl: -o truncates its file first, and a broken transfer leaves it partial.
          fs.writeFileSync(cmd[cmd.indexOf("-o") + 1], rc === 0 ? "#!/bin/sh\n" : "");
          if (rc === 0) downloaded = true;
          return [rc, out];
        }
        return [127, "command not found"];
      }) as Runner;
      return { runner, calls };
    }
    const linux = { install: true, platform: "linux" as const, arch: "x64" };

    it("names the asset for the OS and chip", () => {
      expect(releaseAsset("linux", "x64")).toBe("telepresence-linux-amd64");
      expect(releaseAsset("linux", "arm64")).toBe("telepresence-linux-arm64");
      expect(releaseAsset("darwin", "arm64")).toBe("telepresence-darwin-arm64");
      expect(releaseAsset("darwin", "x64")).toBe("telepresence-darwin-amd64");
      expect(releaseAsset("win32", "x64")).toBeNull();
      expect(releaseAsset("linux", "ia32")).toBeNull();
    });

    it("on Linux downloads to ~/.local/bin without brew, then verifies", () => {
      const { runner, calls } = linuxRunner();
      const steps = syncTelepresence(runner, false, { ...linux, home: tpHome });
      expect(calls.some((c) => c[0] === "brew")).toBe(false);
      expect(calls).toContainEqual([
        "curl",
        "-fL",
        downloadUrl("telepresence-linux-amd64"),
        "-o",
        `${target()}.download`,
      ]);
      expect(fs.existsSync(`${target()}.download`)).toBe(false);
      expect(fs.statSync(target()).mode & 0o111).not.toBe(0);
      expect(steps[0].ok).toBe(true);
      expect(steps[0].detail).toContain("2.31.0");
      expect(steps[0].detail).toContain("sudo");
    });

    it("on Linux, when ~/.local/bin is not on PATH, names the export line", () => {
      const { runner } = linuxRunner({ onPath: false });
      const steps = syncTelepresence(runner, false, { ...linux, home: tpHome });
      expect(steps[0].ok).toBe(false);
      expect(steps[0].optional).toBe(true);
      expect(steps[0].detail).toContain('export PATH="$HOME/.local/bin:$PATH"');
    });

    it("a failed download leaves an existing client as it was, with no partial file", () => {
      fs.mkdirSync(path.dirname(target()), { recursive: true });
      fs.writeFileSync(target(), "old client", { mode: 0o755 });
      const { runner } = linuxRunner({ curl: [18, "transfer closed with bytes remaining"] });
      syncTelepresence(runner, false, { ...linux, home: tpHome });
      expect(fs.readFileSync(target(), "utf8")).toBe("old client");
      expect(fs.existsSync(`${target()}.download`)).toBe(false);
    });

    it("an older client earlier on PATH is named, not taken for the download's version", () => {
      const { runner } = linuxRunner({ onPath: "older" });
      const steps = syncTelepresence(runner, false, { ...linux, home: tpHome });
      expect(steps[0].ok).toBe(false);
      expect(steps[0].optional).toBe(true);
      expect(steps[0].detail).toContain("2.31.0");
      expect(steps[0].detail).toContain("2.19.0");
      expect(steps[0].detail).toContain('export PATH="$HOME/.local/bin:$PATH"');
      expect(steps[0].detail).not.toContain("still <");
    });

    it("a failed download is optional and names the manual command", () => {
      const { runner } = linuxRunner({ curl: [22, "The requested URL returned error: 404"] });
      const steps = syncTelepresence(runner, false, { ...linux, home: tpHome });
      expect(steps[0].ok).toBe(false);
      expect(steps[0].optional).toBe(true);
      expect(steps[0].detail).toContain("404");
      expect(steps[0].detail).toContain("curl -fL");
    });

    it("an unsupported platform or arch runs no download", () => {
      const { runner, calls } = linuxRunner();
      const steps = syncTelepresence(runner, false, { ...linux, arch: "ia32", home: tpHome });
      expect(calls.some((c) => c[0] === "curl")).toBe(false);
      expect(steps[0].optional).toBe(true);
      expect(steps[0].detail).toContain("no Telepresence release for linux/ia32");
    });

    it("an Intel Mac without brew gets the amd64 hint", () => {
      const runner = fakeRunner({ "telepresence version": [127, "not found"] });
      const steps = syncTelepresence(runner, false, {
        install: true,
        platform: "darwin",
        arch: "x64",
        home: tpHome,
      });
      expect(steps[0].detail).toContain("telepresence-darwin-amd64");
      expect(steps[0].detail).toContain("/usr/local/bin/telepresence");
    });
  });
});

describe("syncPlaywright", () => {
  const DRY_RUN = `npx -y playwright@${PLAYWRIGHT_VERSION} install --dry-run chromium`;
  let browserDir: string;
  beforeEach(() => {
    browserDir = path.join(home.dir, "ms-playwright", "chromium-1243");
  });
  const dryRun = (): [number, string] => [
    0,
    `Chrome for Testing\n  Install location:    ${browserDir}\n`,
  ];
  const markInstalled = () => {
    fs.mkdirSync(browserDir, { recursive: true });
    fs.writeFileSync(path.join(browserDir, "INSTALLATION_COMPLETE"), "");
  };
  const neverRun = (cmd: string[]): number => {
    throw new Error(`unexpected install: ${cmd.join(" ")}`);
  };

  it("is a no-op when the pinned build is already installed", () => {
    markInstalled();
    const steps = syncPlaywright(fakeRunner({ [DRY_RUN]: dryRun() }), false, neverRun);
    expect(steps[0].ok).toBe(true);
  });

  it("installs when only a different build is cached, then verifies", () => {
    fs.mkdirSync(path.join(home.dir, "ms-playwright", "chromium-1234"), { recursive: true });
    const installs: string[][] = [];
    const steps = syncPlaywright(fakeRunner({ [DRY_RUN]: dryRun() }), false, (cmd) => {
      installs.push(cmd);
      markInstalled();
      return 0;
    });
    expect(installs).toEqual([
      ["npx", "-y", `playwright@${PLAYWRIGHT_VERSION}`, "install", "chromium"],
    ]);
    expect(steps[0].ok).toBe(true);
  });

  it("treats a half-finished download (no completion marker) as missing", () => {
    fs.mkdirSync(browserDir, { recursive: true });
    const steps = syncPlaywright(fakeRunner({ [DRY_RUN]: dryRun() }), true);
    expect(steps[0].ok).toBe(false);
  });

  it("never installs in check mode", () => {
    const steps = syncPlaywright(fakeRunner({ [DRY_RUN]: dryRun() }), true, neverRun);
    expect(steps[0]).toMatchObject({ ok: false, optional: true });
  });

  it("warns, not fails, when the install does not produce the browser", () => {
    const steps = syncPlaywright(fakeRunner({ [DRY_RUN]: dryRun() }), false, () => 1);
    expect(steps[0]).toMatchObject({ ok: false, optional: true });
  });

  it("never reports present when the dry-run lists no install locations", () => {
    const steps = syncPlaywright(
      fakeRunner({ [DRY_RUN]: [0, "npm notice: new version available"] }),
      false,
      neverRun,
    );
    expect(steps[0]).toMatchObject({ ok: false, optional: true });
  });

  it("warns when npx is unavailable", () => {
    const steps = syncPlaywright(fakeRunner({}), false, neverRun);
    expect(steps[0]).toMatchObject({ ok: false, optional: true });
  });
});

describe("syncVscodeExtension", () => {
  const LIST = "code --list-extensions --show-versions";
  let root: string;
  beforeEach(() => {
    // A stand-in package root: package.json carries the version, dist/ the .vsix.
    root = fs.mkdtempSync(path.join(os.tmpdir(), "vsix-"));
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "0.3.0" }));
    fs.mkdirSync(path.join(root, "dist"));
    fs.writeFileSync(path.join(root, "dist", "werkmeister-workspaces.vsix"), "");
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  const sync = (runner: Runner, checkOnly: boolean, install = false) =>
    syncVscodeExtension(checkOnly, install, vscodeExtensionState(runner, root), runner);

  it("reports the bundled version, already installed, as ok", () => {
    const runner = fakeRunner({
      [LIST]: [0, "redhat.vscode-yaml@1.15.0\nJBBZ.werkmeister-vscode@0.3.0\n"],
    });
    const steps = sync(runner, false, true);
    expect(steps[0].ok).toBe(true);
    expect(steps[0].detail).toContain("0.3.0");
    expect(runner.calls.some((c) => c.includes("--install-extension"))).toBe(false);
  });

  it("installs the bundled .vsix when asked and it is missing", () => {
    const runner = fakeRunner({ [LIST]: [0, ""], "code --install-extension": [0, "installed"] });
    const steps = sync(runner, false, true);
    expect(steps[0].ok).toBe(true);
    expect(runner.calls).toContainEqual([
      "code",
      "--install-extension",
      path.join(root, "dist", "werkmeister-workspaces.vsix"),
      "--force",
    ]);
  });

  it("treats a missing extension as ok when not asked to install", () => {
    const steps = sync(fakeRunner({ [LIST]: [0, ""] }), false);
    expect(steps[0].ok).toBe(true);
    expect(steps[0].detail).toContain("not installed");
  });

  it("warns on a stale extension, and never installs in check mode", () => {
    const runner = fakeRunner({ [LIST]: [0, "jbbz.werkmeister-vscode@0.2.0\n"] });
    const steps = sync(runner, true, true);
    expect(steps[0]).toMatchObject({ ok: false, optional: true });
    expect(steps[0].detail).toContain("0.2.0");
    expect(runner.calls.some((c) => c.includes("--install-extension"))).toBe(false);
  });

  it("skips with a hint when the `code` CLI is not on PATH", () => {
    const steps = sync(fakeRunner({}), false, true);
    expect(steps[0].ok).toBe(true);
    expect(steps[0].detail).toContain("Shell Command");
  });

  it("never installs a checkout's build — only a packaged .vsix", () => {
    fs.rmSync(path.join(root, "dist", "werkmeister-workspaces.vsix"));
    const runner = fakeRunner({ [LIST]: [0, ""] });
    const steps = sync(runner, false, true);
    expect(steps[0].ok).toBe(true);
    expect(steps[0].detail).toContain("checkout");
    expect(runner.calls.some((c) => c.includes("--install-extension"))).toBe(false);
  });

  it("marks a failed install optional", () => {
    const runner = fakeRunner({
      [LIST]: [0, ""],
      "code --install-extension": [1, "Error: corrupt"],
    });
    const steps = sync(runner, false, true);
    expect(steps[0]).toMatchObject({ ok: false, optional: true });
    expect(steps[0].detail).toContain("corrupt");
  });

  it("ships the extension at the CLI's version — setup compares the two", () => {
    const read = (p: string) =>
      JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "../../../../..", p), "utf8"));
    expect(read("packages/werkmeister-vscode/package.json").version).toBe(
      read("apps/cli/package.json").version,
    );
  });
});

describe("syncVscodeExtension from a checkout (SW-378)", () => {
  const LIST = "code --list-extensions --show-versions";
  let base: string;
  let root: string;
  beforeEach(() => {
    // A stand-in monorepo: root is apps/cli with no packaged .vsix, the extension's package beside it.
    base = fs.mkdtempSync(path.join(os.tmpdir(), "vsix-checkout-"));
    root = path.join(base, "apps/cli");
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "0.65.0" }));
    const ext = path.join(base, "packages/werkmeister-vscode");
    fs.mkdirSync(ext, { recursive: true });
    fs.writeFileSync(path.join(ext, "package.json"), JSON.stringify({ version: "0.65.0" }));
  });
  afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

  it("reports an installed extension older than the checkout's as drift", () => {
    const runner = fakeRunner({ [LIST]: [0, "jbbz.werkmeister-vscode@0.36.2\n"] });
    const steps = syncVscodeExtension(true, false, vscodeExtensionState(runner, root), runner);
    expect(steps[0]).toMatchObject({ ok: false, optional: true });
    expect(steps[0].detail).toContain("0.36.2");
    expect(steps[0].detail).toContain("0.65.0");
  });
});

describe("checkPrerequisites (SW-637)", () => {
  const ALL: Record<string, [number, string]> = {
    "claude --version": [0, "2.1.0 (Claude Code)"],
    "git --version": [0, "git version 2.53.0"],
    "docker info": [0, "Client:\nServer:"],
    "docker compose version": [0, "Docker Compose version v5.5.0"],
  };
  const without = (prefix: string) =>
    Object.fromEntries(Object.entries(ALL).filter(([k]) => !k.startsWith(prefix)));
  const row = (steps: Step[], label: string) => steps.find((s) => s.label === label) as Step;

  it("passes four required rows on a machine that has everything", () => {
    const steps = checkPrerequisites(fakeRunner(ALL), "22.3.0");
    expect(steps.map((s) => [s.label, s.ok, s.optional ?? false])).toEqual([
      ["harness", true, false],
      ["git", true, false],
      ["Node.js", true, false],
      ["docker", true, false],
    ]);
  });

  it("installedHarnesses lists the harness CLIs on PATH (SW-1539)", () => {
    expect(installedHarnesses(fakeRunner(ALL))).toEqual(["claude"]);
    const others = fakeRunner({
      "codex --version": [0, "0.166.0"],
      "opencode --version": [1, "broken"],
    });
    expect(installedHarnesses(others)).toEqual(["opencode", "codex"]);
    expect(installedHarnesses(fakeRunner({}))).toEqual([]);
  });

  it("names the install link when docker is missing, not the daemon", () => {
    const docker = row(checkPrerequisites(fakeRunner(without("docker")), "22.3.0"), "docker");
    expect(docker.ok).toBe(false);
    expect(docker.detail).toContain("https://docs.docker.com/engine/install/");
    expect(docker.detail).not.toContain("daemon");
  });

  it("says the daemon isn't running when docker exists but docker info fails", () => {
    const runner = fakeRunner({
      ...ALL,
      "docker info": [1, "Client:\n Version: 29\nServer:\nfailed to connect to the docker API"],
    });
    const docker = row(checkPrerequisites(runner, "22.3.0"), "docker");
    expect(docker.ok).toBe(false);
    expect(docker.detail).toContain("daemon isn't running");
    expect(docker.detail).toContain("failed to connect to the docker API");
  });

  it("quotes docker 27's stderr error, not its trailing 'errors pretty printing info'", () => {
    const out =
      "Client:\n Version: 27\nServer:\nCannot connect to the Docker daemon at unix:///x.sock\nerrors pretty printing info";
    const docker = row(
      checkPrerequisites(fakeRunner({ ...ALL, "docker info": [1, out] }), "22.3.0"),
      "docker",
    );
    expect(docker.detail).toContain("Cannot connect to the Docker daemon");
    expect(docker.detail).not.toContain("pretty printing");
  });

  it("reports a failing docker compose version as missing Compose v2", () => {
    const runner = fakeRunner({ ...ALL, "docker compose version": [1, "unknown command"] });
    const docker = row(checkPrerequisites(runner, "22.3.0"), "docker");
    expect(docker.ok).toBe(false);
    expect(docker.detail).toContain("Compose v2");
  });

  it("gives an install hint for missing git, old Node and no harness", () => {
    const steps = checkPrerequisites(fakeRunner(without("docker")), "20.11.0");
    expect(row(checkPrerequisites(fakeRunner(without("git")), "22.3.0"), "git").detail).toContain(
      "xcode-select --install",
    );
    const stub = fakeRunner({
      ...ALL,
      "git --version": [1, "xcrun: error: invalid active developer path"],
    });
    expect(row(checkPrerequisites(stub, "22.3.0"), "git")).toMatchObject({ ok: false });
    expect(row(checkPrerequisites(stub, "22.3.0"), "git").detail).toContain("xcrun: error");
    expect(row(steps, "Node.js")).toMatchObject({ ok: false });
    expect(row(steps, "Node.js").detail).toContain("nvm install 22");
    const none = row(checkPrerequisites(fakeRunner(without("claude")), "22.3.0"), "harness");
    expect(none.ok).toBe(false);
    expect(none.detail).toContain("https://docs.claude.com/en/docs/claude-code/setup");
  });

  it("accepts OpenCode or Codex as the harness", () => {
    const runner = fakeRunner({ ...without("claude"), "opencode --version": [0, "1.0.0"] });
    expect(row(checkPrerequisites(runner, "22.3.0"), "harness")).toMatchObject({
      ok: true,
      detail: "opencode",
    });
  });

  it("skips the plugin step with a note, not a failure, when claude is missing", async () => {
    const steps = await runSetup({
      checkOnly: true,
      reposRoot: home.dir,
      runner: fakeRunner({}),
      hostnames: [],
      pathDirs: {},
    });
    expect(row(steps, "claude CLI")).toMatchObject({ ok: false, optional: true });
    expect(row(steps, "claude CLI").detail).toContain("skipped");
  });
});

describe("severity", () => {
  it("keeps optional failures out of the exit-code count", () => {
    // The rule commands/setup.ts applies: only `!ok && !optional` fails a run.
    const steps: Step[] = [
      { label: "a", ok: true, detail: "" },
      { label: "b", ok: false, detail: "", optional: true },
      { label: "c", ok: false, detail: "" },
    ];
    expect(steps.filter((s) => !s.ok && !s.optional)).toHaveLength(1);
    expect(steps.filter((s) => !s.ok && s.optional)).toHaveLength(1);
  });
});

describe("syncRepo", () => {
  const spec = {
    name: DEMO_SERVICES_REPO,
    url: DEMO_SERVICES_REPO_URL,
    missingConsequence:
      "The demo backend/frontend services will not start until it is cloned there.",
  };

  it("clones the spec's own url, not a hardcoded one", () => {
    // Regression guard for the generalization: this used to be
    // syncWorkspaceRepo with the workspace repo's URL baked into the body, so
    // a second repo would have silently cloned the wrong thing.
    const runner = fakeRunner({ "git clone": [0, ""] });
    const steps = syncRepo(home.dir, spec, runner, false);
    expect(steps[0].ok).toBe(true);
    expect(runner.calls[0]).toEqual([
      "git",
      "clone",
      DEMO_SERVICES_REPO_URL,
      path.join(home.dir, DEMO_SERVICES_REPO),
    ]);
  });

  it("clones nothing in check mode", () => {
    const runner = fakeRunner({ "git clone": [0, ""] });
    const steps = syncRepo(home.dir, spec, runner, true);
    expect(steps[0].ok).toBe(false);
    expect(runner.calls).toEqual([]);
  });

  it("explains an unreachable remote with this spec's consequence", () => {
    const runner = fakeRunner({ "git clone": [128, "ERROR: Repository not found."] });
    const steps = syncRepo(home.dir, spec, runner, false);
    expect(steps[0].ok).toBe(false);
    // Optional: a missing demo repo must never fail the whole setup run.
    expect(steps[0].optional).toBe(true);
    expect(steps[0].detail).toContain("demo backend/frontend services will not start");
    expect(steps[0].detail).not.toContain("plain directories");
  });
});

describe("workspace repo", () => {
  const label = `repo ${OLD_RECORD_CLONE}`;

  it("defaults to the authenticated GitHub user's own repo", () => {
    const runner = fakeRunner({ "gh api user": [0, "octocat\n"] });
    expect(defaultWorkspaceRepo(runner)).toBe(`octocat/${NEW_WORKSPACE_REPO}`);
  });

  it("resolves nothing when gh is absent or logged out", () => {
    expect(defaultWorkspaceRepo(fakeRunner({}))).toBe("");
    expect(defaultWorkspaceRepo(fakeRunner({ "gh api": [1, "gh: not logged in"] }))).toBe("");
    expect(githubOwners(fakeRunner({}))).toEqual([]);
  });

  it("offers the personal account first, then the orgs gh reports", () => {
    const runner = fakeRunner({
      "gh api user/orgs": [0, "acme\nwidgets\nocto cat\n"], // the invalid login is dropped
      "gh api user": [0, "octocat\n"],
    });
    expect(githubOwners(runner)).toEqual(["octocat", "acme", "widgets"]);
  });

  it("still offers the personal account when the org lookup fails", () => {
    const runner = fakeRunner({
      "gh api user/orgs": [1, "HTTP 403: missing read:org scope"],
      "gh api user": [0, "octocat"],
    });
    expect(githubOwners(runner)).toEqual(["octocat"]);
  });

  it("clones the configured owner's repo", async () => {
    const runner = fakeRunner({ "git clone": [0, ""] });
    const steps = await runSetup({
      reposRoot: home.dir,
      runner,
      workspaceRepo: "acme/sandbox-workspace",
      hostnames: [],
      pathDirs: {},
    });
    expect(steps.find((s) => s.label === label)?.ok).toBe(true);
    expect(runner.calls).toContainEqual([
      "git",
      "clone",
      "https://github.com/acme/sandbox-workspace.git",
      path.join(home.dir, OLD_RECORD_CLONE),
    ]);
  });

  it("fails --check when the checkout's origin is not the configured repo (SW-205)", async () => {
    fs.mkdirSync(path.join(home.dir, OLD_RECORD_CLONE, ".git"), { recursive: true });
    const runner = fakeRunner({
      "git -C": [0, "https://github.com/JayAndCory/sandbox-workspace.git\n"],
    });
    const steps = await runSetup({
      checkOnly: true,
      reposRoot: home.dir,
      runner,
      workspaceRepo: "jbbz-sandbox/sandbox-workspace",
      hostnames: [],
      pathDirs: {},
    });
    const step = steps.find((s) => s.label === label) as (typeof steps)[number];
    expect([step.ok, step.optional ?? false]).toEqual([false, false]);
    expect(step.detail).toContain("JayAndCory/sandbox-workspace");
    expect(step.detail).toContain("jbbz-sandbox/sandbox-workspace");
  });

  it("passes --check when origin is the configured repo in SSH form (SW-205)", async () => {
    fs.mkdirSync(path.join(home.dir, OLD_RECORD_CLONE, ".git"), { recursive: true });
    const steps = await runSetup({
      checkOnly: true,
      reposRoot: home.dir,
      runner: fakeRunner({ "git -C": [0, "git@github.com:jbbz-sandbox/sandbox-workspace.git\n"] }),
      workspaceRepo: "jbbz-sandbox/sandbox-workspace",
      hostnames: [],
      pathDirs: {},
    });
    expect(steps.find((s) => s.label === label)?.ok).toBe(true);
  });

  it("warns rather than guessing when no repo can be resolved", async () => {
    const steps = await runSetup({
      checkOnly: true,
      reposRoot: home.dir,
      runner: fakeRunner({}), // no gh, and the temp config names no repo
      hostnames: [],
      pathDirs: {},
    });
    const step = steps.find((s) => s.label === `repo ${NEW_WORKSPACE_REPO}`) as Step;
    expect([step.ok, step.optional]).toEqual([false, true]);
    expect(step.detail).toContain("overrides.workspace_repo");
  });
});

describe("workspace repo origin (SW-205)", () => {
  const OLD = "https://github.com/JayAndCory/sandbox-workspace.git";
  const spec = {
    name: OLD_RECORD_CLONE,
    url: workspaceRepoUrl("jbbz-sandbox/sandbox-workspace"),
    missingConsequence: "",
  };
  let dest: string;
  // Real git for the remote edits on a fixture checkout; fetch and pull are canned so nothing reaches GitHub.
  const network: string[][] = [];
  const gitRunner: Runner = (cmd) => {
    if (cmd.includes("fetch") || cmd.includes("pull")) {
      network.push(cmd);
      return [0, ""];
    }
    const r = spawnSync(cmd[0], cmd.slice(1), { encoding: "utf8" });
    return [r.status ?? 1, r.stdout + r.stderr];
  };
  const remotes = () => spawnSync("git", ["-C", dest, "remote", "-v"], { encoding: "utf8" }).stdout;

  beforeEach(() => {
    network.length = 0;
    dest = path.join(home.dir, OLD_RECORD_CLONE);
    spawnSync("git", ["init", "-q", "-b", "main", dest]);
    spawnSync("git", ["-C", dest, "remote", "add", "origin", OLD]);
  });

  it("reduces SSH and HTTPS remote URLs to the same owner/repo", () => {
    for (const url of [
      "git@github.com:o/r.git",
      "https://github.com/o/r.git",
      "https://github.com/o/r",
    ]) {
      expect(originSlug(url)).toBe("o/r");
    }
  });

  it("repoints origin, keeps the old URL under its owner's name, then fetches", () => {
    const steps = syncRepo(home.dir, spec, gitRunner, false, true);
    expect(steps[0].ok).toBe(true);
    expect(remotes()).toContain(`origin\t${spec.url} (fetch)`);
    expect(remotes()).toContain(`jayandcory\t${OLD} (fetch)`);
    expect(network[0]).toEqual(["git", "-C", dest, "fetch", "origin"]);
  });

  it("without consent changes nothing, fetches nothing, and prints the fix", () => {
    const steps = syncRepo(home.dir, spec, gitRunner, false, false);
    expect([steps[0].ok, steps[0].optional ?? false]).toEqual([false, false]);
    expect(steps[0].detail).toContain(`git -C ${dest} remote set-url origin ${spec.url}`);
    expect(remotes()).toContain(`origin\t${OLD} (fetch)`);
    expect(network).toEqual([]);
  });
});

describe("demo-services clone gating and registry ordering", () => {
  // Gated on the wizard's answer OR on-disk presence: the registry is
  // generated AFTER the clones now, so it cannot be the gate any more, and a
  // `--check` run (no answers) must still report a repo that is already there.
  const runSetupNow = (demo = false) =>
    runSetup({
      checkOnly: true,
      reposRoot: home.dir,
      runner: fakeRunner({}),
      hostnames: [],
      pathDirs: {},
      demo,
    });

  it("includes the repo when the wizard said yes", async () => {
    const labels = (await runSetupNow(true)).map((s) => s.label);
    expect(labels).toContain(`repo ${DEMO_SERVICES_REPO}`);
    expect(labels).toContain(`repo ${NEW_WORKSPACE_REPO}`);
  });

  it("includes the repo when it is already checked out", async () => {
    // syncRepo treats a dir without .git as "not a checkout" — still a step, but be honest.
    fs.mkdirSync(path.join(home.dir, DEMO_SERVICES_REPO, ".git"), { recursive: true });
    const labels = (await runSetupNow(false)).map((s) => s.label);
    expect(labels).toContain(`repo ${DEMO_SERVICES_REPO}`);
  });

  it("skips the repo on a fresh machine that declined the demo", async () => {
    const labels = (await runSetupNow(false)).map((s) => s.label);
    expect(labels).not.toContain(`repo ${DEMO_SERVICES_REPO}`);
    // The workspace root repo is unconditional — it is not demo content.
    expect(labels).toContain(`repo ${NEW_WORKSPACE_REPO}`);
  });

  it("generates the registry after the clone steps and fails loud with no fragments", async () => {
    const steps = await runSetupNow(true);
    const labels = steps.map((s) => s.label);
    const registryAt = labels.indexOf("config services.yaml");
    expect(registryAt).toBeGreaterThan(labels.indexOf(`repo ${DEMO_SERVICES_REPO}`));
    expect(registryAt).toBeGreaterThan(labels.indexOf(`repo ${NEW_WORKSPACE_REPO}`));
    expect(steps[registryAt].ok).toBe(false);
    expect(steps[registryAt].detail).toContain("no .werkmeister/services.yaml found");
  });

  it("generates the registry from a fragment it finds under repos_root", async () => {
    const fragmentDir = path.join(home.dir, "demo-services", ".werkmeister");
    fs.mkdirSync(fragmentDir, { recursive: true });
    fs.mkdirSync(path.join(home.dir, "demo-services", ".git"), { recursive: true });
    fs.writeFileSync(
      path.join(fragmentDir, "services.yaml"),
      "services:\n  backend:\n    path: apps/backend\n",
    );
    const steps = await runSetup({
      checkOnly: false,
      reposRoot: home.dir,
      runner: fakeRunner({ "git clone": [0, ""], claude: [0, ""] }),
      hostnames: [],
      pathDirs: {},
      demo: false,
      registry: { legacyDir: null, k8sContext: "kind-dev" },
    });
    expect(detail(steps, "config services.yaml")).toContain("generated");
    const text = fs.readFileSync(path.join(home.dir, "services.yaml"), "utf8");
    expect(text).toContain("k8s_context: kind-dev");
    expect(text).toContain("repo: demo-services");
  });

  it("writes the repos the wizard left unticked before it generates the registry (SW-1579)", async () => {
    for (const repo of ["api", "web"])
      home.write(`${repo}/.werkmeister/services.yaml`, `services:\n  ${repo}: {}\n`);
    const setup = (checkOnly: boolean, off: string[]) =>
      runSetup({
        checkOnly,
        reposRoot: home.dir,
        runner: fakeRunner({ "git clone": [0, ""], claude: [0, ""] }),
        hostnames: [],
        pathDirs: {},
        registry: { legacyDir: null, repos: { shown: ["api", "web"], off } },
      });
    const read = (name: string) =>
      parseYaml(fs.readFileSync(path.join(home.dir, name), "utf8")) as Record<string, object>;

    // Record every path the run writes: none may leave the temp home.
    isolateHome(home.dir);
    const written: string[] = [];
    const spies = (
      ["writeFileSync", "appendFileSync", "mkdirSync", "renameSync", "copyFileSync"] as const
    ).map((name) => {
      const real = fsModule[name] as (...args: unknown[]) => unknown;
      const target = name === "renameSync" || name === "copyFileSync" ? 1 : 0;
      return vi.spyOn(fsModule, name).mockImplementation(((...args: unknown[]) => {
        written.push(path.resolve(String(args[target])));
        return real(...args);
      }) as never);
    });
    syncBuiltinESMExports();
    try {
      const steps = await setup(false, ["web"]);
      expect(detail(steps, "repos on this machine")).toBe("on: api; off: web");
    } finally {
      for (const spy of spies) spy.mockRestore();
      syncBuiltinESMExports();
      restoreHome();
    }
    expect(written).toContain(path.join(home.dir, "services.local.yaml"));
    expect(written).toContain(path.join(home.dir, "services.yaml"));
    expect(written.filter((p) => !p.startsWith(home.dir))).toEqual([]);
    expect(read("services.local.yaml").disabled_fragments).toEqual(["web"]);
    expect(Object.keys(read("services.yaml").services)).toEqual(["api"]);

    await setup(true, []);
    expect(read("services.local.yaml").disabled_fragments).toEqual(["web"]);
  });
});

describe("syncClaudeStandardsDir", () => {
  let dir: string;
  let settings: string;
  let standards: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-"));
    settings = path.join(dir, ".claude", "settings.json");
    fs.mkdirSync(path.dirname(settings));
    standards = path.join(dir, "standards");
    fs.mkdirSync(standards);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const dirs = () =>
    JSON.parse(fs.readFileSync(settings, "utf8").replace(/^\s*\/\/.*$/gm, "")).permissions
      .additionalDirectories;

  it("skips when Claude Code's settings dir is missing, creating nothing", () => {
    const missing = path.join(dir, "nope", "settings.json");
    const [step] = syncClaudeStandardsDir(false, true, missing, standards);
    expect(step).toMatchObject({ ok: true });
    expect(step.detail).toContain("not found");
    expect(fs.existsSync(path.dirname(missing))).toBe(false);
  });

  it("skips when the standards dir is missing, leaving settings untouched", () => {
    fs.writeFileSync(settings, "{}");
    const [step] = syncClaudeStandardsDir(false, true, settings, path.join(dir, "gone"));
    expect(step.ok).toBe(true);
    expect(step.detail).toContain("not found");
    expect(fs.readFileSync(settings, "utf8")).toBe("{}");
  });

  it("grants the dir, keeping comments and other keys", () => {
    fs.writeFileSync(settings, '{\n  // mine\n  "model": "opus"\n}\n');
    const [step] = syncClaudeStandardsDir(false, true, settings, standards);
    expect(step).toMatchObject({ ok: true, detail: `granted in ${settings}` });
    const text = fs.readFileSync(settings, "utf8");
    expect(text).toContain("// mine");
    expect(text).toContain('"model": "opus"');
    expect(dirs()).toEqual([standards]);
  });

  it("appends to an existing list, and a second run changes nothing", () => {
    fs.writeFileSync(
      settings,
      JSON.stringify({ permissions: { additionalDirectories: ["/other"] } }),
    );
    syncClaudeStandardsDir(false, true, settings, standards);
    const text = fs.readFileSync(settings, "utf8");
    expect(dirs()).toEqual(["/other", standards]);
    const [again] = syncClaudeStandardsDir(false, true, settings, standards);
    expect(again.detail).toBe(`granted in ${settings}`);
    expect(fs.readFileSync(settings, "utf8")).toBe(text);
  });

  it("counts a ~ entry that expands to the dir as granted", () => {
    const home = process.env.HOME;
    process.env.HOME = dir;
    try {
      const before = JSON.stringify({ permissions: { additionalDirectories: ["~/standards"] } });
      fs.writeFileSync(settings, before);
      const [step] = syncClaudeStandardsDir(false, true, settings, standards);
      expect(step.detail).toBe(`granted in ${settings}`);
      expect(fs.readFileSync(settings, "utf8")).toBe(before);
    } finally {
      process.env.HOME = home;
    }
  });

  it("never writes without a yes, and --check stays green", () => {
    fs.writeFileSync(settings, "{}");
    for (const [checkOnly, install] of [
      [true, true],
      [false, false],
    ]) {
      const [step] = syncClaudeStandardsDir(checkOnly, install, settings, standards);
      expect(step).toMatchObject({
        ok: true,
        detail: "not granted (opt in via `werkmeister machine setup`)",
      });
    }
    expect(fs.readFileSync(settings, "utf8")).toBe("{}");
  });

  it.each([
    ["an unparsable file", "{ nope"],
    ["a non-array additionalDirectories", '{"permissions": {"additionalDirectories": "x"}}'],
  ])("refuses to edit %s", (_name, body) => {
    fs.writeFileSync(settings, body);
    const [step] = syncClaudeStandardsDir(false, true, settings, standards);
    expect(step).toMatchObject({ ok: false, optional: true });
    expect(fs.readFileSync(settings, "utf8")).toBe(body);
  });
});

describe("syncEditorSchemas", () => {
  let dir: string;
  let settings: string;
  const schemas = "/opt/sandbox/infra/schemas";
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "vscode-"));
    settings = path.join(dir, "settings.json");
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("skips when VS Code is not installed", () => {
    const [step] = syncEditorSchemas(false, true, path.join(dir, "nope", "settings.json"), schemas);
    expect(step.ok).toBe(true);
    expect(step.detail).toContain("not found");
  });

  it("never writes without a yes, and --check stays green", () => {
    fs.writeFileSync(settings, "{}");
    for (const [checkOnly, install] of [
      [true, true],
      [false, false],
    ]) {
      const [step] = syncEditorSchemas(checkOnly, install, settings, schemas);
      expect(step.ok).toBe(true);
    }
    expect(fs.readFileSync(settings, "utf8")).toBe("{}");
  });

  it("maps both schemas, keeps comments, replaces a stale path, and is then a no-op", () => {
    fs.writeFileSync(
      settings,
      '{\n    // mine\n    "editor.tabSize": 2,\n    "yaml.schemas": {\n' +
        '        "/old/infra/schemas/workspace.schema.json": "**/.werkmeister/workspace.yml",\n' +
        '        "/k8s.json": "*.k8s.yaml",\n    },\n}\n',
    );
    const [step] = syncEditorSchemas(false, true, settings, schemas);
    expect(step.ok).toBe(true);
    const text = fs.readFileSync(settings, "utf8");
    expect(text).toContain("// mine");
    expect(text).toContain('"/k8s.json": "*.k8s.yaml"');
    expect(text).not.toContain("/old/");
    const mapped = JSON.parse(text.replace(/\/\/.*$/gm, "").replace(/,(\s*[}\]])/g, "$1"))[
      "yaml.schemas"
    ];
    expect(mapped[`${schemas}/services-fragment.schema.json`]).toEqual([
      "**/.werkmeister/services.yaml",
    ]);
    expect(mapped[`${schemas}/workspace.schema.json`]).toEqual(["**/.werkmeister/workspace.yml"]);

    syncEditorSchemas(false, true, settings, schemas);
    expect(fs.readFileSync(settings, "utf8")).toBe(text);
  });

  it("flags a stale mapping in --check without touching it", () => {
    const before =
      '{"yaml.schemas": {"/old/workspace.schema.json": "**/.werkmeister/workspace.yml"}}';
    fs.writeFileSync(settings, before);
    const [step] = syncEditorSchemas(true, false, settings, schemas);
    expect(step).toMatchObject({ ok: false, optional: true });
    expect(fs.readFileSync(settings, "utf8")).toBe(before);
  });

  it("refuses to edit an unparsable settings file", () => {
    fs.writeFileSync(settings, "{ nope");
    const [step] = syncEditorSchemas(false, true, settings, schemas);
    expect(step).toMatchObject({ ok: false, optional: true });
    expect(fs.readFileSync(settings, "utf8")).toBe("{ nope");
  });
});

describe("workspaceRepoProblems (SW-1365)", () => {
  const slug = "jbbz-sandbox/sandbox-workspace";
  const clone = () => path.join(home.dir, OLD_RECORD_CLONE);
  const withClone = () => fs.mkdirSync(path.join(clone(), ".git"), { recursive: true });
  const visible = { "gh repo view": [0, "{}"] as [number, string] };

  it("reports a repo gh cannot see, with the setting to fix", () => {
    const runner = fakeRunner({ "gh repo view": [1, "Could not resolve to a Repository"] });
    withClone();
    const text = workspaceRepoProblems(home.dir, "jbbz-sandbox/sandbox-workspaces", runner).join(
      "\n",
    );
    expect(text).toContain("gh repo view jbbz-sandbox/sandbox-workspaces");
    expect(text).toContain("overrides.workspace_repo");
  });

  it("reports a missing clone with the clone command for the configured repo", () => {
    const problems = workspaceRepoProblems(home.dir, slug, fakeRunner(visible));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(`git clone ${workspaceRepoUrl(slug)} ${clone()}`);
  });

  it("reports a clone whose origin differs, with a set-url command", () => {
    withClone();
    const runner = fakeRunner({
      ...visible,
      "git -C": [0, "https://github.com/JayAndCory/sandbox-workspace.git\n"],
    });
    const problems = workspaceRepoProblems(home.dir, slug, runner);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(
      `git -C ${clone()} remote set-url origin ${workspaceRepoUrl(slug)}`,
    );
  });

  it("passes a visible repo with a matching clone, in SSH form too", () => {
    withClone();
    const runner = fakeRunner({ ...visible, "git -C": [0, `git@github.com:${slug}.git\n`] });
    expect(workspaceRepoProblems(home.dir, slug, runner)).toEqual([]);
  });

  it("makes machine setup fail on a repo gh cannot see, via the same check", async () => {
    const steps = await runSetup({
      checkOnly: true,
      reposRoot: home.dir,
      runner: fakeRunner({ "gh repo view": [1, "Could not resolve to a Repository"] }),
      workspaceRepo: "jbbz-sandbox/sandbox-workspaces",
      hostnames: [],
      pathDirs: {},
    });
    const bad = steps.filter((s) => s.label === "repo sandbox-workspaces" && !s.ok);
    expect(bad.map((s) => s.optional ?? false)).toContain(false);
    expect(bad[0].detail).toContain("gh repo view jbbz-sandbox/sandbox-workspaces");
  });

  it("says nothing about visibility when gh is missing or logged out", () => {
    withClone();
    const git = { "git -C": [0, `git@github.com:${slug}.git\n`] as [number, string] };
    expect(workspaceRepoProblems(home.dir, slug, fakeRunner(git))).toEqual([]); // gh: 127
    const loggedOut = fakeRunner({
      ...git,
      "gh repo view": [4, "To get started with GitHub CLI, please run: gh auth login"],
    });
    expect(workspaceRepoProblems(home.dir, slug, loggedOut)).toEqual([]);
  });
});

describe("project sign-ins", () => {
  const row = (steps: Step[], label: string) => steps.find((s) => s.label === label) as Step;
  const signIns = () =>
    runSetup({
      checkOnly: true,
      reposRoot: home.dir,
      runner: fakeRunner({}),
      hostnames: [],
      pathDirs: {},
      // No network: the stub answers for each project's tracker.
      projectAuth: async (p) =>
        p.name === "acme"
          ? { ok: true, who: "Jory", fix: "" }
          : { ok: false, reason: "not signed in", fix: "gh auth login" },
    });

  it("--check shows one sign-in line per project; an invalid one names project add", async () => {
    home.writeConfig({
      projects: {
        acme: {
          tracker: { id: "jira", site: "jory.atlassian.net", email: "j@jory.dev", project: "SW" },
          default: true,
        },
        tools: { tracker: { id: "github", repos: ["acme/api"] } },
        main: { tracker: { id: "jira" } },
      },
    });
    const steps = await signIns();
    expect(row(steps, "project acme")).toMatchObject({ ok: true });
    expect(row(steps, "project acme").detail).toContain("jira SW @ jory.atlassian.net");
    expect(row(steps, "project acme").detail).toContain("Jory");
    expect(row(steps, "project tools")).toMatchObject({ ok: false, optional: true });
    expect(row(steps, "project tools").detail).toContain("gh auth login");
    expect(row(steps, "project main")).toMatchObject({ ok: false, optional: true });
    expect(row(steps, "project main").detail).toContain("werkmeister project add main");
    expect(steps.some((s) => s.label.startsWith("jira token"))).toBe(false);
  });

  it("--check reports two default projects, naming the command that fixes it", async () => {
    home.writeConfig({
      projects: {
        api: { tracker: { id: "github", org: "acme" }, default: true },
        web: { tracker: { id: "github", org: "acme" }, default: true },
      },
    });
    const step = row(await signIns(), "projects");
    expect(step).toMatchObject({ ok: false, optional: true });
    expect(step.detail).toMatch(/only one project may set default: true \(api, web\)/);
    expect(step.detail).toContain("werkmeister project default <name>");
  });

  it("no projects, no sign-in lines", async () => {
    const steps = await signIns();
    expect(steps.filter((s) => s.label.startsWith("project "))).toEqual([]);
  });
});

describe("workspaceRepoChoices", () => {
  const MARKED = "# ws\n\nThe workspace-root repo for acme workspaces.\n";
  const list = (...repos: [string, string][]) =>
    JSON.stringify(repos.map(([nameWithOwner, pushedAt]) => ({ nameWithOwner, pushedAt })));

  it("lists the current repo first even when gh cannot see it", () => {
    expect(workspaceRepoChoices("acme/ws", fakeRunner({}))).toEqual({
      choices: ["acme/ws"],
      labels: { "acme/ws": "acme/ws (current)" },
      create: [],
      default: "acme/ws",
    });
  });

  it("offers recognized repos with their push date and a create entry for an owner without one", () => {
    const runner = fakeRunner({
      "gh api user/orgs": [0, "acme\n"],
      "gh api user": [0, "octocat\n"],
      "gh repo list octocat": [0, "[]"],
      "gh repo list acme": [
        0,
        list(
          ["acme/ws-workspace", "2026-11-26T10:00:00Z"],
          ["acme/tools-workspace", "2026-11-01T10:00:00Z"],
          ["acme/api", "2026-11-02T10:00:00Z"],
        ),
      ],
      "gh api repos/acme/ws-workspace/readme": [0, MARKED],
      "gh api repos/acme/tools-workspace/readme": [0, "# tools\n"],
    });
    expect(workspaceRepoChoices("", runner)).toEqual({
      choices: ["acme/ws-workspace", "octocat/werkmeister-workspace"],
      labels: {
        "acme/ws-workspace": "acme/ws-workspace (pushed 2026-11-26)",
        "octocat/werkmeister-workspace": "Create octocat/werkmeister-workspace (new, private)",
      },
      create: ["octocat/werkmeister-workspace"],
      default: "acme/ws-workspace",
    });
    expect(runner.calls.some((c) => c.join(" ").includes("repos/acme/api/readme"))).toBe(false);
  });

  it("a configured repo that is also recognized is listed once, as current", () => {
    const runner = fakeRunner({
      "gh api user/orgs": [0, ""],
      "gh api user": [0, "acme\n"],
      "gh repo list acme": [0, list(["acme/ws-workspace", "2026-11-26T10:00:00Z"])],
      "gh api repos/acme/ws-workspace/readme": [0, MARKED],
    });
    const r = workspaceRepoChoices("acme/ws-workspace", runner);
    expect(r.choices).toEqual(["acme/ws-workspace"]);
    expect(r.labels["acme/ws-workspace"]).toBe("acme/ws-workspace (current)");
    expect(r.create).toEqual([]);
    expect(r.default).toBe("acme/ws-workspace");
  });

  it("with nothing configured or found, the default is the login's create entry", () => {
    const runner = fakeRunner({
      "gh api user/orgs": [0, "acme\n"],
      "gh api user": [0, "octocat\n"],
      "gh repo list": [0, "[]"],
    });
    const r = workspaceRepoChoices("", runner);
    expect(r.create).toEqual(["octocat/werkmeister-workspace", "acme/werkmeister-workspace"]);
    expect(r.default).toBe("octocat/werkmeister-workspace");
  });
});

describe("createWorkspaceRepo", () => {
  /** A runner that records every call, fails *failOn*'s git verb (or gh create), and snapshots what `add` staged. */
  function recorder(failOn?: string) {
    const calls: string[][] = [];
    const staged: Record<string, string> = {};
    const runner: Runner = (cmd) => {
      calls.push(cmd);
      if (cmd[0] === "git" && cmd.includes("add")) {
        const dir = cmd[cmd.indexOf("-C") + 1];
        for (const f of fs.readdirSync(dir).filter((f) => f !== ".git"))
          staged[f] = fs.readFileSync(path.join(dir, f), "utf8");
      }
      return failOn && verb(cmd) === failOn ? [1, `${failOn} refused`] : [0, ""];
    };
    return { calls, staged, runner };
  }
  const verb = (c: string[]) =>
    c[0] === "gh"
      ? c.slice(0, 3).join(" ")
      : `git ${c.find((a) => ["init", "add", "commit", "push"].includes(a))}`;

  it("commits the scaffold locally, then creates the repo and pushes main", () => {
    const { calls, staged, runner } = recorder();
    expect(createWorkspaceRepo("octocat/werkmeister-workspace", runner)).toEqual({
      ok: true,
      detail: "",
    });
    // Local steps first: a commit that fails leaves nothing on GitHub.
    expect(calls.map(verb)).toEqual([
      "git init",
      "git add",
      "git commit",
      "gh repo create",
      "git push",
    ]);
    expect(calls[3]).toContain("--private");
    // The scaffold commit needs no identity, signing or hooks from the machine's git config.
    const commit = calls[2].join(" ");
    for (const flag of ["user.name=", "user.email=", "commit.gpgsign=false", "core.hooksPath="])
      expect(commit).toContain(flag);
    // git before 2.28 has no `init -b`; the push names main instead.
    expect(calls[0]).not.toContain("-b");
    expect(calls[4]).toContain("https://github.com/octocat/werkmeister-workspace.git");
    expect(calls[4].at(-1)).toBe("HEAD:main");
    expect(Object.keys(staged).sort()).toEqual([".gitignore", "README.md"]);
    expect(staged["README.md"]).toContain("The workspace-root repo for");
    expect(staged[".gitignore"]).toContain("/.env");
  });

  it("a failed commit creates nothing on GitHub", () => {
    const { calls, runner } = recorder("git commit");
    const r = createWorkspaceRepo("octocat/werkmeister-workspace", runner);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("git commit refused");
    expect(calls.some((c) => c[0] === "gh")).toBe(false);
  });

  it("a failed create stops before the push and names it", () => {
    const { calls, runner } = recorder("gh repo create");
    const r = createWorkspaceRepo("octocat/werkmeister-workspace", runner);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain("gh repo create refused");
    expect(calls.some((c) => c.includes("push"))).toBe(false);
  });
});

describe("root workspace (SW-1227)", () => {
  it("--check reports the root CLAUDE.md as a warning and writes nothing", async () => {
    const root = path.join(home.dir, "features");
    fs.mkdirSync(root);
    const steps = await runSetup({
      checkOnly: true,
      reposRoot: home.dir,
      runner: fakeRunner({}),
      hostnames: [],
      pathDirs: { workspaces_root: root },
    });
    expect(steps.find((s) => s.label === "root CLAUDE.md")).toMatchObject({
      ok: false,
      optional: true,
      detail: `missing — would create ${path.join(root, "CLAUDE.md")}`,
    });
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it("the wizard's yes adds the block above a hand-written file", () => {
    const root = path.join(home.dir, "features");
    fs.mkdirSync(root);
    const file = path.join(root, "CLAUDE.md");
    fs.writeFileSync(file, "# mine\n");
    const [row] = syncRootWorkspace(false, { root, projects: [], addToHandWritten: true });
    expect(row).toMatchObject({ ok: true });
    const text = fs.readFileSync(file, "utf8");
    expect(text.startsWith(ROOT_BEGIN)).toBe(true);
    expect(text.endsWith(`${ROOT_END}\n\n# mine\n`)).toBe(true);
  });
});
