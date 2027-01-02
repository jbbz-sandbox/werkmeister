// The one server's contract (SW-48): every tool once, by its one name, the
// UI-only tools hidden from the model, and the two ui:// resources — over the
// in-memory transport the dashboard's /api/tool uses.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  onFakeDocker,
  pinWerkmeisterRoot,
  withSandboxHome,
} from "../../packages/werkmeister-core/test/fixtures.mjs";

// Never the real ~/.sandbox: core resolves its dot dir from HOME.
process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-tools-home-"));
// skills check on an icm workspace reads the vendored skills from the source root (SW-1457).
pinWerkmeisterRoot();

const { createServer } = await import("./dist/main.js");

async function connect() {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer().connect(serverSide);
  const client = new Client({ name: "tools.test", version: "0" });
  await client.connect(clientSide);
  return client;
}

// The SessionEnd hook stops through this tool too, so its record must not read as an agent's call.
test("stop records whether the session's end or a caller asked for it (SW-1603)", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-stop-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ws = path.join(root, "ws");
  fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
  fs.writeFileSync(path.join(ws, ".env"), "FEATURE=feat\n");
  const client = await connect();
  const why = async (args) => {
    const r = await client.callTool({ name: "stop", arguments: { workspace: "ws", ...args } });
    assert.ok(!r.isError, JSON.stringify(r.content));
    return JSON.parse(fs.readFileSync(path.join(ws, ".werkmeister", "last-stop.json"), "utf8")).why;
  };
  await withSandboxHome(
    () =>
      onFakeDocker(ws, async () => {
        assert.match(await why({ session_end: true }), /the session's auto-stop/);
        assert.match(await why({}), /the `stop` MCP tool/);
      }),
    { config: `paths:\n  workspaces_root: ${root}\n` },
  );
});

const MERGED = [
  "list-workspaces",
  "create-workspace-form",
  "create-workspace",
  "status",
  "up",
  "stop",
  "restart",
  "down",
  "pause",
  "resume",
  "close-out",
  "connect",
  "open-feature",
  "remove-service",
];
const GONE = [
  "workspace-status",
  "workspace-action",
  "sandbox-connect",
  "open",
  "remove",
  "workspace",
];
const APP_ONLY = [
  "workspace-form-schema",
  "issue-form-data",
  "refine-prompt",
  "issue-statuses",
  "claude-turn-status",
];

test("every verb has one name: the merged names are listed, the old ones are not", async () => {
  const { tools } = await (await connect()).listTools();
  const names = tools.map((t) => t.name);
  assert.equal(new Set(names).size, names.length, "no tool registered twice");
  for (const n of MERGED) assert.ok(names.includes(n), `missing ${n}`);
  for (const n of GONE) assert.ok(!names.includes(n), `old name still served: ${n}`);
});

test("the Claude harness tools keep their names and workspace argument (SW-187)", async () => {
  const { tools } = await (await connect()).listTools();
  for (const n of [
    "claude-transcript",
    "claude-send",
    "claude-turn-status",
    "claude-resume",
    "relay-check",
  ]) {
    const t = tools.find((x) => x.name === n);
    assert.ok(t, `missing ${n}`);
    assert.ok(t.description, `${n} has a description`);
    assert.ok(t.inputSchema?.properties?.workspace, `${n} has a workspace argument`);
  }
  const resume = tools.find((x) => x.name === "claude-resume");
  assert.ok(resume.inputSchema.properties.prompt, "claude-resume takes a prompt");
});

test("claude-resume in VS Code: the reply says another running session may show instead (SW-1748)", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mcp-resume-")));
  const saved = { platform: process.platform, PATH: process.env.PATH };
  t.after(() => {
    Object.defineProperty(process, "platform", { value: saved.platform });
    process.env.PATH = saved.PATH;
    delete process.env.WERKMEISTER_LAUNCHER;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const ws = path.join(root, "ws");
  fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
  fs.writeFileSync(path.join(ws, ".werkmeister/workspace.yml"), "feature: f1\n");
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "open"), `#!/bin/sh\necho "$*" >"${root}/opened"\n`, {
    mode: 0o755,
  });
  const client = await connect();
  await withSandboxHome(
    async () => {
      const sessions = path.join(
        process.env.HOME,
        ".claude/projects",
        ws.replace(/[^a-zA-Z0-9]/g, "-"),
      );
      fs.mkdirSync(sessions, { recursive: true });
      fs.writeFileSync(path.join(sessions, "s-1.jsonl"), "");
      // Only the fake `open`; VS Code is opened on macOS alone.
      process.env.PATH = bin;
      process.env.WERKMEISTER_LAUNCHER = "vscode";
      Object.defineProperty(process, "platform", { value: "darwin" });
      const r = await client.callTool({
        name: "claude-resume",
        arguments: { workspace: "ws", sessionId: "s-1" },
      });
      assert.equal(
        r.content[0].text,
        `Asked VS Code to resume session s-1 in ${ws}. If a session is already running in the workspace, ` +
          "VS Code shows that one or a warning instead.",
      );
    },
    { config: `paths:\n  workspaces_root: ${root}\n` },
  );
  assert.match(fs.readFileSync(path.join(root, "opened"), "utf8"), /mode=resume&session=s-1/);
});

test("the UI-only tools are visible to the app only", async () => {
  const { tools } = await (await connect()).listTools();
  for (const n of APP_ONLY) {
    assert.deepEqual(tools.find((t) => t.name === n)?._meta?.ui?.visibility, ["app"], n);
  }
  assert.equal(
    tools.filter((t) => t._meta?.ui?.visibility).length,
    APP_ONLY.length,
    "no other tool is hidden",
  );
});

test("the App tools point at the form and list resources, and both are listed", async () => {
  const client = await connect();
  const { tools } = await client.listTools();
  const uri = (n) => tools.find((t) => t.name === n)?._meta?.ui?.resourceUri;
  assert.equal(uri("create-workspace-form"), "ui://workspace/mcp-app.html");
  assert.equal(uri("list-workspaces"), "ui://workspace/mcp-list.html");
  const { resources } = await client.listResources();
  assert.deepEqual(resources.map((r) => r.uri).sort(), [
    "ui://workspace/mcp-app.html",
    "ui://workspace/mcp-list.html",
  ]);
});

test("workspace-scoped tools take one optional `workspace` argument", async () => {
  const { tools } = await (await connect()).listTools();
  for (const n of [
    "up",
    "down",
    "pause",
    "resume",
    "open-feature",
    "close-out",
    "workspace-pr",
    "claude-send",
  ]) {
    const schema = tools.find((t) => t.name === n)?.inputSchema;
    assert.ok(schema?.properties?.workspace, `${n} has a workspace argument`);
    assert.ok(!schema?.properties?.feature && !schema?.properties?.name, `${n} has no second id`);
    assert.ok(!(schema?.required ?? []).includes("workspace"), `${n}: workspace is optional`);
  }
});

test("close-out takes an optional skip_postmortem reason beside abandon (SW-108)", async () => {
  const { tools } = await (await connect()).listTools();
  const schema = tools.find((t) => t.name === "close-out")?.inputSchema;
  assert.equal(schema?.properties?.skip_postmortem?.type, "string");
  assert.ok(!(schema?.required ?? []).includes("skip_postmortem"));
});

test("a tool call goes through to core: list-workspaces reads the workspaces root", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-tools-root-"));
  fs.mkdirSync(path.join(root, "alpha"));
  try {
    await withSandboxHome(
      async () => {
        const r = await (await connect()).callTool({ name: "list-workspaces", arguments: {} });
        assert.ok(!r.isError, JSON.stringify(r.content));
        assert.deepEqual(
          r.structuredContent.workspaces.map((w) => w.name),
          ["alpha"],
        );
        // No UI capability on this client, so the text is the markdown table.
        assert.match(r.content[0].text, /\| \[alpha\]/);
      },
      { config: `paths:\n  workspaces_root: ${root}\n` },
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("hooks: written on claude, unavailable on mcp, written with the missing ones on opencode, written on cursor (SW-188, SW-385, SW-1533)", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-tools-root-"));
  for (const [name, harness] of [
    ["claudews", ""],
    ["mcpws", "harness: mcp\n"],
    ["ocws", "harness: opencode\n"],
    ["curws", "harness: cursor\n"],
  ]) {
    fs.mkdirSync(path.join(root, name, ".werkmeister"), { recursive: true });
    fs.writeFileSync(
      path.join(root, name, ".werkmeister", "workspace.yml"),
      `context_strategy: icm\n${harness}`,
    );
  }
  try {
    await withSandboxHome(
      async () => {
        const client = await connect();
        const claude = await client.callTool({
          name: "hooks",
          arguments: { workspace: "claudews" },
        });
        assert.ok(!claude.isError, JSON.stringify(claude.content));
        assert.equal(claude.structuredContent.hooks, "written");
        assert.ok(fs.existsSync(path.join(root, "claudews", ".claude", "settings.json")));

        const mcp = await client.callTool({ name: "hooks", arguments: { workspace: "mcpws" } });
        assert.ok(!mcp.isError, JSON.stringify(mcp.content));
        assert.match(mcp.structuredContent.hooks, /^unavailable: /);
        assert.match(mcp.content[0].text, /unavailable/);
        assert.ok(!fs.existsSync(path.join(root, "mcpws", ".claude")));

        const oc = await client.callTool({ name: "hooks", arguments: { workspace: "ocws" } });
        assert.ok(!oc.isError, JSON.stringify(oc.content));
        assert.equal(
          oc.structuredContent.hooks,
          "written; not run on opencode: session-start context, auto-stop",
        );
        assert.ok(fs.existsSync(path.join(root, "ocws", ".opencode", "plugins", "werkmeister.js")));
        assert.ok(!fs.existsSync(path.join(root, "ocws", ".claude")));

        // SW-1533: Grok runs Claude-shaped hooks, so every one maps.
        const cur = await client.callTool({ name: "hooks", arguments: { workspace: "curws" } });
        assert.ok(!cur.isError, JSON.stringify(cur.content));
        assert.equal(cur.structuredContent.hooks, "written");
        assert.ok(fs.existsSync(path.join(root, "curws", ".cursor", "hooks.json")));
        assert.ok(!fs.existsSync(path.join(root, "curws", ".claude")));
      },
      { config: `paths:\n  workspaces_root: ${root}\n` },
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("notes: an icm workspace lists its stage-output decisions and graduates one", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-tools-root-"));
  const ws = path.join(root, "icmws");
  const std = path.join(root, "standards");
  fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
  fs.writeFileSync(path.join(ws, ".werkmeister", "workspace.yml"), "context_strategy: icm\n");
  fs.mkdirSync(path.join(ws, "stages", "01_reproduce", "output"), { recursive: true });
  fs.writeFileSync(
    path.join(ws, "stages", "01_reproduce", "output", "repro.md"),
    "## Proposed fix\n\nstatus: decided\n",
  );
  fs.mkdirSync(path.join(std, "widgets"), { recursive: true });
  fs.writeFileSync(
    path.join(std, "widgets", "STANDARD.md"),
    "---\ndomain: widgets\nsummary: W\n---\n\n# W\n\n## Rules\n\n- a\n\n## Don't\n\n- b\n",
  );
  try {
    await withSandboxHome(
      async () => {
        const client = await connect();
        const list = await client.callTool({
          name: "notes",
          arguments: { workspace: "icmws", action: "list" },
        });
        assert.ok(!list.isError, JSON.stringify(list.content));
        const [decision] = list.structuredContent.decisions;
        assert.equal(
          path.relative(ws, decision.path),
          "stages/01_reproduce/output/repro.md#proposed-fix",
        );

        const r = await client.callTool({
          name: "notes",
          arguments: {
            workspace: "icmws",
            action: "graduate",
            notePath: decision.path,
            domain: "widgets",
            kind: "rule",
          },
        });
        assert.ok(!r.isError, JSON.stringify(r.content));
        assert.match(
          fs.readFileSync(path.join(std, "widgets", "STANDARD.md"), "utf8"),
          /TODO\(graduate\): fill from decision 001, see stages\/01_reproduce\/output\/repro\.md#proposed-fix/,
        );
        assert.match(
          fs.readFileSync(path.join(ws, ".werkmeister", "graduations.yml"), "utf8"),
          /status: graduating/,
        );
      },
      { config: `paths:\n  workspaces_root: ${root}\noverrides:\n  standards_dir: ${std}\n` },
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// SW-184: the CLI verbs that had no tool, and the reads the VS Code extension polls.
const DAEMON_TOOLS = [
  "clean",
  "stats",
  "optimize",
  "metrics",
  "metrics-trends",
  "cache",
  "registry",
  "resources",
  "budget",
  "intercepts",
];

test("the daemon tools are listed, and clean/cache prune default to a dry run", async () => {
  const { tools } = await (await connect()).listTools();
  for (const n of DAEMON_TOOLS)
    assert.ok(
      tools.some((t) => t.name === n),
      `missing ${n}`,
    );
  for (const n of ["clean", "cache"]) {
    const dryRun = tools.find((t) => t.name === n)?.inputSchema.properties?.dryRun;
    assert.match(dryRun?.description ?? "", /Default true/, n);
  }
  // SW-781: the Flow tab's range buttons.
  const range = tools.find((t) => t.name === "metrics")?.inputSchema.properties?.range;
  assert.deepEqual(range?.enum, ["7d", "30d", "90d", "all"]);
  assert.ok(!tools.find((t) => t.name === "metrics")?.inputSchema.required?.includes("range"));
  // SW-782: a Flow card asks for its workspace's timeline.
  const metricsIn = tools.find((t) => t.name === "metrics")?.inputSchema;
  assert.equal(metricsIn?.properties?.workspace?.type, "string");
  assert.ok(!metricsIn?.required?.includes("workspace"));
  // SW-1097: the Metrics tab's series.
  const trends = tools.find((t) => t.name === "metrics-trends");
  assert.deepEqual(trends?.inputSchema.properties?.range?.enum, ["7d", "30d", "90d", "all"]);
  assert.deepEqual(trends?.inputSchema.properties?.bucket?.enum, ["day", "week"]);
  assert.deepEqual(trends?.inputSchema.required ?? [], []);
  assert.equal(trends?.annotations?.readOnlyHint, true);
  const row = trends?.outputSchema?.properties?.rows?.items;
  for (const k of [
    "bucket",
    "byVersion",
    "stages",
    "slowest",
    "byModel",
    "leadToMerge",
    "leadToRelease",
    "gate",
    "tests",
    // SW-1100: tokens after the stages, per-ticket cost, the costliest tickets, abandoned spend.
    "unstagedTokens",
    "perTicket",
    "costliest",
    "abandonedSpend",
    // SW-1107: workspaces per Flow column at the bucket's end.
    "flow",
    // SW-403: the quality metrics.
    "ci",
    "rework",
    "postmortems",
    "coverage",
  ])
    assert.ok(row?.properties?.[k], `rows[] has ${k}`);
  assert.equal(row?.properties?.byVersion?.type, "object");
  assert.deepEqual(Object.keys(row?.properties?.flow?.properties ?? {}).sort(), [
    "abandoned",
    "awaiting-release",
    "done",
    "pr-open",
    "ready",
    "working",
  ]);
  assert.ok(row?.properties?.byVersion?.additionalProperties?.properties?.flow, "byVersion flow");
  // SW-1101: gate minutes by row kind, and the range-wide suites for the slowest-suites table.
  assert.ok(row?.properties?.gate?.properties?.byKind, "gate.byKind");
  for (const k of ["suites", "suitesByVersion"])
    assert.ok(trends?.outputSchema?.properties?.[k], `output has ${k}`);
});

test("a workspace-scoped server lists only the workspace verbs", async () => {
  const { WORKSPACE_SCOPED_TOOLS } = await import("./dist/scope.js");
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer({ scoped: true }).connect(serverSide);
  const client = new Client({ name: "tools.test", version: "0" });
  await client.connect(clientSide);
  const names = (await client.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(names, [...WORKSPACE_SCOPED_TOOLS].sort());
});

// SW-1143: a malformed `stages:` entry comes back as the `[err]` line init prints, with no stack.
test("skills: an over-long stages: entry returns an [err] line, not a stack", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-tools-root-"));
  fs.mkdirSync(path.join(root, "ws", ".werkmeister"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "ws", ".werkmeister", "workspace.yml"),
    "context_strategy: icm\nwork_type: feature\nservices: api\n",
  );
  try {
    await withSandboxHome(
      async () => {
        const r = await (await connect()).callTool({
          name: "skills",
          arguments: { workspace: "ws", action: "check" },
        });
        assert.equal(r.isError, true);
        assert.match(
          r.content[0].text,
          /^\[err\] services\.yaml: service 'api' stages\.research is 601 characters \(max 600\)/,
        );
        assert.doesNotMatch(r.content[0].text, /\n\s+at /);
      },
      {
        config: `paths:\n  workspaces_root: ${root}\n`,
        services: `services:\n  api:\n    stages:\n      research: "${"x".repeat(601)}"\n`,
      },
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("metrics and metrics-trends take a work_type filter; the report's per-type fields pass the output schema (SW-1212)", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-tools-root-"));
  try {
    await withSandboxHome(
      async () => {
        const { sandboxHome } = await import("../../packages/werkmeister-core/dist/config.js");
        const dir = path.join(sandboxHome(), "metrics");
        fs.mkdirSync(dir, { recursive: true });
        const at = new Date(Date.now() - 3_600_000).toISOString();
        const before = new Date(Date.now() - 7_200_000).toISOString();
        fs.writeFileSync(
          path.join(dir, `events-${at.slice(0, 7)}.jsonl`),
          [
            {
              event: "workspace.create",
              workspace: "w",
              duration_ms: 1,
              result: "ok",
              work_type: "bugfix",
            },
            // SW-403: the quality fields must pass the output schema with values in them.
            { event: "gate.end", workspace: "w", run: "g", exit: 0 },
            // SW-1211: so must the PR steps; the PR opened an hour before `at`.
            { event: "pr.open", workspace: "w", pr: "p", at: before },
            { event: "pr.ready", workspace: "w", pr: "p", id: "r", at: before },
            { event: "pr.merged", workspace: "w", pr: "p" },
            {
              event: "ci.result",
              workspace: "w",
              pr: "p",
              commit: "c",
              result: "error",
              duration_ms: 600_000,
            },
            {
              event: "coverage",
              source: "ci-main",
              commit: "c",
              package: "core",
              lines: 80,
              branches: 70,
              functions: 90,
              statements: 80,
            },
            // SW-1348
            { event: "defect.escaped", workspace: "w", ticket: "SW-1", bug: "SW-2" },
            // SW-1683
            {
              event: "standard.load",
              workspace: "w",
              session: "s",
              strategy: "icm",
              standard: "testing",
              loaded: "before",
              edits: 2,
              stale_edits: 1,
            },
          ]
            .map((e) => `${JSON.stringify({ v: 1, at, ...e })}\n`)
            .join(""),
        );
        const client = await connect();
        const { tools } = await client.listTools();
        for (const n of ["metrics", "metrics-trends"]) {
          const wt = tools.find((t) => t.name === n)?.inputSchema.properties?.work_type;
          assert.equal(wt?.type, "string", n);
        }
        const r = await client.callTool({ name: "metrics", arguments: { work_type: "bugfix" } });
        assert.ok(!r.isError, JSON.stringify(r.content));
        assert.equal(r.structuredContent.workType, "bugfix");
        assert.deepEqual(Object.keys(r.structuredContent.byWorkType), ["bugfix"]);
        assert.deepEqual(
          r.structuredContent.byWorkType.bugfix.columns.map((c) => c.column),
          ["working", "ready", "pr-open", "awaiting-release"],
        );
        const one = await client.callTool({ name: "metrics", arguments: { workspace: "w" } });
        assert.ok(!one.isError, JSON.stringify(one.content));
        assert.deepEqual(one.structuredContent.board[2].steps, [
          { step: "ci", count: 1, p50Minutes: 60, p90Minutes: 60 },
        ]);
        assert.equal(one.structuredContent.timelineSteps[0].step, "ci");
        const loads = { sessions: 1, before: 1, after: 0, never: 0, compacted: 1, noEdits: 0 };
        assert.deepEqual(one.structuredContent.standards, {
          testing: { ...loads, byStrategy: { icm: loads } },
        });
        const t = await client.callTool({
          name: "metrics-trends",
          arguments: { work_type: "bugfix" },
        });
        assert.ok(!t.isError, JSON.stringify(t.content));
        // The events sit an hour back: just after UTC midnight that is the previous bucket, not the last.
        const last = t.structuredContent.rows.findLast((row) => row.bucket <= at.slice(0, 10));
        assert.equal(last.ci.failedAfterGreenGate, 1);
        assert.equal(last.escapedDefects, 1);
        assert.deepEqual(last.coverage.core, {
          lines: 80,
          branches: 70,
          functions: 90,
          tests: null,
        });
        const bad = await client.callTool({ name: "metrics", arguments: { work_type: "Bug Fix" } });
        assert.ok(bad.isError, "a value off the work_type pattern is refused");
      },
      { config: `paths:\n  workspaces_root: ${root}\n  repos_root: ${root}\n` },
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
