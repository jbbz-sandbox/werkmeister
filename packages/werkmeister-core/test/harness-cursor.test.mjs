// The Cursor / Grok Build adapter (SW-1533): a `harness: cursor` workspace gets the generic MCP
// layout, Claude-shaped hooks in .cursor/hooks.json with `version: 1`, and the werkmeister MCP
// server in .cursor/mcp.json with this workspace's token.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { daemonPort } from "../dist/daemon_client.js";
import { CURSOR_AGENT_STATE_EVENTS } from "../dist/harness/claude/hooks_gen.js";
import { harnessLayoutFor, parseHarnessId } from "../dist/harness/layout.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { writeWorkspaceGitignore } from "../dist/worktrees.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();
process.env.WERKMEISTER_ROOT = path.join(import.meta.dirname, "..", "..", "..", "apps", "cli");

async function cursorWorkspace(fn, { mcpJson, harnessLine = "harness: cursor\n" } = {}) {
  const std = fs.mkdtempSync(path.join(os.tmpdir(), "cursor-std-"));
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cursor-ws-")));
  try {
    fs.mkdirSync(path.join(std, "comments"));
    fs.writeFileSync(
      path.join(std, "comments", "STANDARD.md"),
      '---\ndomain: comments\nuniversal: 1\napplies_to:\n  - "**/*"\nphase: [implement]\nsummary: why\n---\n\n# Comments\n',
    );
    fs.mkdirSync(path.join(root, ".werkmeister"));
    fs.writeFileSync(
      path.join(root, ".werkmeister", "workspace.yml"),
      `task: Cursor run\nwork_type: feature\ncontext_strategy: jit\n${harnessLine}auto_stop: true\n`,
    );
    if (mcpJson !== undefined) {
      fs.mkdirSync(path.join(root, ".cursor"));
      fs.writeFileSync(path.join(root, ".cursor", "mcp.json"), mcpJson);
    }
    const init = async (args = {}) => {
      const reporter = collectingReporter();
      let port;
      await withSandboxHome(
        async () => {
          await withReporter(reporter, () => initWorkspace(args, root));
          port = daemonPort();
        },
        // No `models:`: a cursor init must work with no model configured (BUILTIN_MODELS.cursor = null).
        { config: `overrides:\n  standards_dir: ${std}\n` },
      );
      return { out: reporter.text(), port };
    };
    await fn(root, init);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(std, { recursive: true, force: true });
  }
}

const read = (root, file) => fs.readFileSync(path.join(root, file), "utf8");
const hooksOf = (root) => JSON.parse(read(root, ".cursor/hooks.json")).hooks;
const commands = (entries) => entries.flatMap((e) => e.hooks.map((h) => h.command));
const AGENT_STATE =
  "command -v werkmeister >/dev/null 2>&1 && werkmeister internal agent-state || true";

test("(a) parseHarnessId, harness: cursor and --harness cursor pick the cursor layout", async () => {
  assert.equal(parseHarnessId("cursor"), "cursor");
  await cursorWorkspace(async (root) => assert.equal(harnessLayoutFor(root).id, "cursor"));
  // What `--harness cursor` (or WERKMEISTER_HARNESS=cursor, through the CLI option) passes init.
  await cursorWorkspace(
    async (root, init) => {
      await init({ harness: "cursor" });
      assert.equal(harnessLayoutFor(root).id, "cursor");
      assert.match(read(root, ".werkmeister/workspace.yml"), /^harness: cursor$/m);
    },
    { harnessLine: "" },
  );
});

test("(b, c) jit init on cursor: AGENTS.md, skills, .cursor/hooks.json, no .claude/", async () => {
  await cursorWorkspace(async (root, init) => {
    const { out } = await init();
    assert.ok(!fs.existsSync(path.join(root, ".claude")), ".claude/ written");
    assert.ok(!fs.existsSync(path.join(root, "CLAUDE.md")), "CLAUDE.md written");
    assert.ok(!fs.existsSync(path.join(root, ".devcontainer")), "Claude devcontainer written");
    assert.match(read(root, "AGENTS.md"), /`cursor` harness \(Cursor, now Grok Build\)/);
    assert.match(read(root, "AGENTS.md"), /run `grok --trust` here once/);
    assert.ok(
      fs.readdirSync(path.join(root, ".agents", "skills")).some((d) => d.startsWith("w9r-")),
      "no .agents/skills/w9r-*",
    );
    assert.doesNotMatch(out, /hooks: (unavailable|partial)/);
    assert.match(out, /cursor: run `grok --trust` once in this folder/);

    const file = JSON.parse(read(root, ".cursor/hooks.json"));
    assert.equal(file.version, 1);
    const hooks = file.hooks;
    assert.deepEqual(
      hooks.PreToolUse.filter((e) => e.matcher).map((e) => e.matcher),
      ["Edit|Write", "Bash|mcp__.*create_pull_request"],
    );
    assert.ok(commands(hooks.SessionStart).some((c) => c.includes("werkmeister notes context")));
    for (const event of CURSOR_AGENT_STATE_EVENTS)
      assert.ok(commands(hooks[event]).includes(AGENT_STATE), event);
    assert.equal(hooks.PermissionRequest, undefined);
    const stop = hooks.SessionEnd.flatMap((e) => e.hooks).find((h) =>
      h.command.includes("session-end"),
    );
    assert.equal(stop.timeout, 10);
  });
});

test("(d) .cursor/mcp.json: loopback daemon URL, this workspace's token, mode 0600", async () => {
  await cursorWorkspace(async (root, init) => {
    const { port } = await init();
    const file = path.join(root, ".cursor", "mcp.json");
    assert.ok(path.resolve(file).startsWith(`${root}${path.sep}`));
    const server = JSON.parse(fs.readFileSync(file, "utf8")).mcpServers.werkmeister;
    assert.equal(server.url, `http://127.0.0.1:${port}/mcp`);
    const token = read(root, ".werkmeister/token").trim();
    assert.ok(token);
    assert.deepEqual(server.headers, { Authorization: `Bearer ${token}` });
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  });
});

test("(e) a rerun is byte-identical, and keeps a hand-added hook and another MCP server", async () => {
  const other = { url: "http://example.test/mcp" };
  await cursorWorkspace(
    async (root, init) => {
      await init();
      const hooksFile = path.join(root, ".cursor", "hooks.json");
      // Each init here gets a fresh temp HOME, so a new token: the rest must not change.
      const withoutToken = () =>
        read(root, ".cursor/mcp.json").replace(read(root, ".werkmeister/token").trim(), "<token>");
      const first = [read(root, ".cursor/hooks.json"), withoutToken()];
      await init();
      assert.deepEqual([read(root, ".cursor/hooks.json"), withoutToken()], first);

      const settings = JSON.parse(first[0]);
      settings.hooks.PreToolUse.push({
        matcher: "Bash",
        hooks: [{ type: "command", command: "mine" }],
      });
      fs.writeFileSync(hooksFile, `${JSON.stringify(settings, null, 2)}\n`);
      await init();
      const pre = hooksOf(root).PreToolUse;
      assert.ok(commands(pre).includes("mine"));
      assert.equal(new Set(commands(pre)).size, commands(pre).length, "no managed entry doubled");
      const mcp = JSON.parse(read(root, ".cursor/mcp.json"));
      assert.deepEqual(mcp.mcpServers.other, other);
      assert.equal(mcp.theme, "dark");
    },
    { mcpJson: JSON.stringify({ theme: "dark", mcpServers: { other } }) },
  );
});

test("(f) a .cursor/mcp.json that isn't plain JSON is left as is, with a warning", async () => {
  const mine = '// mine\n{ "mcpServers": {} }\n';
  await cursorWorkspace(
    async (root, init) => {
      const { out } = await init();
      assert.equal(read(root, ".cursor/mcp.json"), mine);
      assert.match(out, /\.cursor\/mcp\.json is not plain JSON; left it as is/);
    },
    { mcpJson: mine },
  );
});

test("(g) the record branch ignores .cursor/mcp.json, which holds the token", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cursor-ignore-"));
  try {
    writeWorkspaceGitignore(root, ["app"]);
    assert.ok(read(root, ".gitignore").split("\n").includes("/.cursor/mcp.json"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
