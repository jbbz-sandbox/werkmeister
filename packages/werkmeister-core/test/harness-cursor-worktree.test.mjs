// SW-1537: Grok reads no config above the git repo it starts in, so each code worktree of a
// `harness: cursor` workspace gets its own hooks, MCP server and pointer, invisible to git there.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { decide } from "../dist/gate.js";
import { writeWorkspaceHooks, writeWorkspaceSettings } from "../dist/harness/claude/hooks_gen.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const TOKEN = "test-token";
const MCP = ".cursor/mcp.json";
const HOOKS = ".grok/hooks/werkmeister.json";
const RULE = ".grok/rules/werkmeister.md";

/** Runs *fn* with a cursor workspace whose repo `code/app` is committed with *files*. */
async function withWorktree(files, fn) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cursor-wt-")));
  const app = path.join(root, "code", "app");
  const write = (dir, rel, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  };
  const git = (...args) => execFileSync("git", ["-C", app, ...args], { encoding: "utf8" });
  try {
    write(root, ".werkmeister/workspace.yml", "harness: cursor\n");
    write(root, ".werkmeister/token", `${TOKEN}\n`);
    for (const [rel, text] of Object.entries({ "README.md": "app\n", ...files }))
      write(app, rel, text);
    git("init", "-q");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "-qm", "init");
    const generate = async () => {
      const reporter = collectingReporter();
      await withSandboxHome(() =>
        withReporter(reporter, () => {
          writeWorkspaceHooks(root);
          writeWorkspaceSettings(root);
        }),
      );
      return reporter.text();
    };
    await fn({ root, app, git, write, generate });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), "utf8");

test("a code worktree gets the hooks, the MCP server and the pointer, all ignored by git", async () => {
  await withWorktree({}, async ({ root, app, git, write, generate }) => {
    const out = await generate();
    assert.match(out, /once in each code worktree/);
    assert.equal(read(app, MCP), read(root, MCP));
    assert.match(read(app, MCP), new RegExp(`Bearer ${TOKEN}`));
    assert.equal(fs.statSync(path.join(app, MCP)).mode & 0o777, 0o600);
    assert.deepEqual(
      JSON.parse(read(app, HOOKS)).hooks,
      JSON.parse(read(root, ".cursor/hooks.json")).hooks,
    );
    const rule = read(app, RULE);
    assert.ok(rule.includes(path.join(root, "AGENTS.md")), rule);
    assert.ok(rule.includes(path.join(root, ".agents", "skills")), rule);

    for (const file of [MCP, HOOKS, RULE]) git("check-ignore", "-q", file);
    assert.equal(git("status", "--porcelain"), "");
    // Only werkmeister's files are ignored: the developer's own beside them still show.
    write(app, ".cursor/rules/mine.mdc", "mine\n");
    write(app, ".grok/hooks/mine.json", "{}\n");
    assert.match(git("status", "--porcelain", "-uall"), /\.cursor\/rules\/mine\.mdc/);
    assert.match(git("status", "--porcelain", "-uall"), /\.grok\/hooks\/mine\.json/);
  });
});

test("a rerun changes nothing", async () => {
  await withWorktree({}, async ({ app, generate }) => {
    await generate();
    const all = () => [MCP, HOOKS, RULE, ".cursor/.gitignore"].map((f) => read(app, f));
    const first = all();
    await generate();
    assert.deepEqual(all(), first);
  });
});

test("a file the repo tracks is left as it is, with a warning, and never gets the token", async () => {
  const mine = '{ "mcpServers": {} }\n';
  await withWorktree({ [MCP]: mine }, async ({ app, git, generate }) => {
    const out = await generate();
    assert.equal(read(app, MCP), mine);
    assert.match(out, /app: git does not ignore \.cursor\/mcp\.json/);
    assert.equal(git("status", "--porcelain"), "");
    assert.ok(fs.existsSync(path.join(app, HOOKS)), "the other files are still written");
  });
});

test("a repo with its own .cursor/.gitignore gets no token where git would see it", async () => {
  await withWorktree({ ".cursor/.gitignore": "/cache\n" }, async ({ app, git, generate }) => {
    const out = await generate();
    assert.equal(read(app, ".cursor/.gitignore"), "/cache\n");
    assert.ok(!fs.existsSync(path.join(app, MCP)));
    assert.match(out, /app: git does not ignore \.cursor\/mcp\.json/);
    assert.equal(git("status", "--porcelain"), "");
  });
});

// The hooks run with the worktree as cwd; a repo's own `.werkmeister/` (its registry fragment) is no workspace.
test("the standards gate finds the workspace from a worktree with its own .werkmeister/", async () => {
  await withWorktree({ ".werkmeister/services.yaml": "services: {}\n" }, ({ root, app, write }) => {
    write(
      root,
      ".werkmeister/standards.json",
      JSON.stringify({
        universal: ["comments"],
        domains: { ui: { applies_to: ["**/*.tsx"], summary: "UI" } },
      }),
    );
    assert.match(decide(app, "s1", path.join(app, "a.ts")) ?? "", /^Standards gate:/);
  });
});
