// SW-1272: init applied the branch fragment (workspaceServices) only to its repo ownership check, so
// the files it writes (restart line, stage text, standards, .mcp.json, agents) missed a branch-only
// service. The allow rules stay on the machine registry on purpose (SW-845/854).

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { sandboxHome, servicesLocalYamlPath } from "../dist/config.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const service = (name, offset, extra = "") =>
  `  ${name}:\n    repo: demo-repo\n    type: api\n    port_offset: ${offset}\n    command: node ${name}.js\n${extra}`;
const QUEUE = service(
  "queue",
  3,
  "    test: pnpm run queue-branch-test\n    stages:\n      research: QUEUE-BRANCH-RESEARCH-TEXT\n",
).replace("type: api", "type: cli");

/** Init a workspace whose branch fragment adds `queue`; the machine registry has only `backend`. */
async function initWithBranchQueue(
  services,
  { queueExtra = "", machineExtra = "", backendExtra = "" } = {},
) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "init-branch-readers-"));
  const ws = path.join(tmp, "features", "demo-ws");
  const worktree = path.join(ws, "demo-repo");
  fs.mkdirSync(path.join(worktree, ".git"), { recursive: true });
  fs.mkdirSync(path.join(worktree, ".werkmeister"));
  fs.writeFileSync(
    path.join(worktree, ".werkmeister", "services.yaml"),
    `services:\n${service("backend", 2)}${QUEUE}${queueExtra}`,
  );
  fs.mkdirSync(path.join(ws, ".werkmeister"));
  fs.writeFileSync(
    path.join(ws, ".werkmeister", "workspace.yml"),
    `task: t\nwork_type: bug\nfeature: demo\nrepos: demo-repo\n${services}context_strategy: icm\n`,
  );
  await withSandboxHome(
    () => withReporter(collectingReporter(), () => initWorkspace({}, ws, { build: false })),
    {
      services: `services:\n${service("backend", 2, backendExtra)}repos:\n  demo-repo:\n    services: [backend]\n${machineExtra}`,
      config: `paths:\n  repos_root: ${path.join(tmp, "repos")}\n  workspaces_root: ${path.dirname(ws)}\n`,
    },
  );
  const read = (p) => fs.readFileSync(path.join(ws, p), "utf8");
  return { tmp, read };
}

test("init's restart line and stage text include a service only the branch adds", async () => {
  const { tmp, read } = await initWithBranchQueue("services: backend,queue\n");
  try {
    // queue is a cli (idle) service on the branch: no watcher, so no `docker restart` for it.
    assert.match(read("AGENTS.md"), /`demo-queue` run no watcher/);
    assert.doesNotMatch(read("AGENTS.md"), /docker restart demo-queue/);
    assert.match(read("stages/01_research/CONTEXT.md"), /QUEUE-BRANCH-RESEARCH-TEXT/);
    // D3: the allow rules stay on the machine registry, so the branch's own test: is not pre-approved.
    assert.doesNotMatch(read(".claude/settings.json"), /queue-branch-test/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("with no services: listed, a repo's branch-only service still reaches the stage text", async () => {
  const { tmp, read } = await initWithBranchQueue("");
  try {
    assert.match(read("stages/01_research/CONTEXT.md"), /QUEUE-BRANCH-RESEARCH-TEXT/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// .mcp.json picks which machine MCP servers the next session loads, so like the allow rules it reads
// the machine registry only: a branch-only service's archetype adds none.
const KUBE =
  "archetypes:\n  kubey:\n    mcp_servers: [kube]\nmcp_servers:\n  kube:\n    command: kube-mcp-marker\n";
const mcpJson = (read) => {
  try {
    return read(".mcp.json");
  } catch {
    return "";
  }
};

test("a branch-only service's archetype adds no MCP server; a machine one still does", async () => {
  const branch = await initWithBranchQueue("services: backend,queue\n", {
    queueExtra: "    archetype: kubey\n",
    machineExtra: KUBE,
  });
  const machine = await initWithBranchQueue("services: backend,queue\n", {
    backendExtra: "    archetype: kubey\n",
    machineExtra: KUBE,
  });
  try {
    assert.doesNotMatch(mcpJson(branch.read), /kube-mcp-marker/);
    assert.match(mcpJson(machine.read), /kube-mcp-marker/);
  } finally {
    fs.rmSync(branch.tmp, { recursive: true, force: true });
    fs.rmSync(machine.tmp, { recursive: true, force: true });
  }
});

test("services.local.yaml stays in the werkmeister home when WERKMEISTER_SERVICES_YAML points elsewhere", async () => {
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "services-elsewhere-"));
  const prev = process.env.WERKMEISTER_SERVICES_YAML;
  process.env.WERKMEISTER_SERVICES_YAML = path.join(elsewhere, "services.yaml");
  try {
    await withSandboxHome((home) => {
      assert.equal(sandboxHome(), home);
      assert.equal(servicesLocalYamlPath(), path.join(home, "services.local.yaml"));
    });
  } finally {
    if (prev === undefined) delete process.env.WERKMEISTER_SERVICES_YAML;
    else process.env.WERKMEISTER_SERVICES_YAML = prev;
    fs.rmSync(elsewhere, { recursive: true, force: true });
  }
});

test("a services.local.yaml left beside a moved services.yaml is named, with where it goes now", async () => {
  const { syncRegistry } = await import("../dist/registry_sync.js");
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "services-elsewhere-"));
  const prev = process.env.WERKMEISTER_SERVICES_YAML;
  process.env.WERKMEISTER_SERVICES_YAML = path.join(elsewhere, "services.yaml");
  fs.writeFileSync(path.join(elsewhere, "services.local.yaml"), "services: {}\n");
  try {
    await withSandboxHome(async (home) => {
      const reporter = collectingReporter();
      await withReporter(reporter, async () => syncRegistry({ checkOnly: true }));
      assert.match(
        reporter.text(),
        new RegExp(
          `${path.join(elsewhere, "services.local.yaml")} is no longer read: per-machine overrides live in ${path.join(home, "services.local.yaml")}`,
        ),
      );
    });
  } finally {
    if (prev === undefined) delete process.env.WERKMEISTER_SERVICES_YAML;
    else process.env.WERKMEISTER_SERVICES_YAML = prev;
    fs.rmSync(elsewhere, { recursive: true, force: true });
  }
});
