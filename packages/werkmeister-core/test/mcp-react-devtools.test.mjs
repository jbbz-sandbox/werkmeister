// SW-1432: agents inspect a React app through chrome-devtools-mcp only where a repo's own archetype
// asks for it, driving the browser this machine has rather than the server's default Chrome.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import * as browser from "../dist/browser.js";
import { resolveWorkspaceMcpServers } from "../dist/mcp_gen.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { REGISTRY_DEFAULTS } from "../dist/scaffold.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const SERVER = "chrome-devtools-react";
const ARCHETYPES = {
  ...REGISTRY_DEFAULTS.archetypes,
  "react-inspect": { test: "npm test", mcp_servers: ["context7", SERVER] },
};

/** Runs init for one service on *archetype* and returns the servers in the workspace's `.mcp.json`. */
async function initServers(archetype, overrides = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-react-devtools-"));
  try {
    const ws = path.join(tmp, "features", "demo-ws");
    fs.mkdirSync(path.join(ws, "demo-repo", ".git"), { recursive: true });
    fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
    fs.writeFileSync(
      path.join(ws, ".werkmeister", "workspace.yml"),
      "task: t\nwork_type: feature\nfeature: demo\nrepos: demo-repo\nservices: web\n",
    );
    await withSandboxHome(
      () => withReporter(collectingReporter(), () => initWorkspace({}, ws, { build: false })),
      {
        // JSON is YAML, so the registry carries the shipped definitions as they are.
        services: JSON.stringify({
          services: {
            web: { repo: "demo-repo", type: "web", port_offset: 1, command: "x", archetype },
          },
          repos: { "demo-repo": { services: ["web"] } },
          archetypes: ARCHETYPES,
          mcp_servers: REGISTRY_DEFAULTS.mcp_servers,
        }),
        config:
          `paths:\n  repos_root: ${path.join(tmp, "repos")}\n  workspaces_root: ${path.dirname(ws)}\n` +
          `overrides: ${JSON.stringify(overrides)}\n`,
      },
    );
    return JSON.parse(fs.readFileSync(path.join(ws, ".mcp.json"), "utf8")).mcpServers;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function withoutChromeBin(fn) {
  const saved = process.env.CHROME_BIN;
  delete process.env.CHROME_BIN;
  try {
    return await fn();
  } finally {
    if (saved !== undefined) process.env.CHROME_BIN = saved;
  }
}

test("no built-in archetype asks for the React DevTools server; a repo's own can", () => {
  const present = Object.fromEntries(
    Object.keys(REGISTRY_DEFAULTS.archetypes).map((a) => [a, ["web"]]),
  );
  assert.ok(!resolveWorkspaceMcpServers(present, ARCHETYPES).includes(SERVER));
  assert.ok(resolveWorkspaceMcpServers({ "react-inspect": ["web"] }, ARCHETYPES).includes(SERVER));
});

test("init: a react-19 service gets context7 alone, exactly as shipped", async () => {
  const servers = await withoutChromeBin(() => initServers("react-19"));
  assert.deepEqual(servers, { context7: REGISTRY_DEFAULTS.mcp_servers.context7 });
});

test("init: an opted-in service gets the server, driving the configured browser", () =>
  withoutChromeBin(async () => {
    // Any file that exists stands in for the browser: init only records the path.
    const { args } = (await initServers("react-inspect", { browser_path: process.execPath }))[
      SERVER
    ];
    assert.ok(args.includes("--categoryExperimentalThirdParty=true"));
    assert.ok(args.includes("--fileNavigations=false"));
    assert.equal(args.at(-1), `--executablePath=${process.execPath}`);
  }));

test("init: with no usable browser configured, the server looks for Chrome itself", () =>
  withoutChromeBin(async () => {
    for (const overrides of [{ browser_path: "/nowhere/browser" }, { browser: "safari" }]) {
      const { args } = (await initServers("react-inspect", overrides))[SERVER];
      assert.equal(args.at(-1), "--channel=stable", JSON.stringify(overrides));
    }
  }));

test("installedBrowserPath: CHROME_BIN wins over the configured browser", () =>
  withoutChromeBin(() =>
    withSandboxHome(
      () => {
        assert.equal(browser.installedBrowserPath(), process.execPath);
        process.env.CHROME_BIN = import.meta.filename;
        try {
          assert.equal(browser.installedBrowserPath(), import.meta.filename);
        } finally {
          delete process.env.CHROME_BIN;
        }
      },
      { config: `overrides:\n  browser_path: ${process.execPath}\n` },
    ),
  ));
