// SW-144: `werkmeister feature up` must leave a workspace's record branch clean. The
// files it writes are either ignored (slot-dependent compose, runtime state) or
// already what init-workspace wrote (settings allows).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { refreshWorkspaceSettings } from "../dist/lifecycle.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { strategyById } from "../dist/strategies/index.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { ensureGeneratedIgnored, writeWorkspaceGitignore } from "../dist/worktrees.js";
import { pinWerkmeisterRoot, withRecordWorktree, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

test("compose and runtime state are ignored; the record's own files are not", () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "record-gi-"));
  try {
    execFileSync("git", ["init", "-q", ws]);
    writeWorkspaceGitignore(ws, ["sandbox"]);
    const ignored = (paths) => {
      try {
        return execFileSync("git", ["check-ignore", ...paths], { cwd: ws, encoding: "utf8" })
          .trim()
          .split("\n")
          .filter(Boolean);
      } catch {
        return []; // exit 1: none ignored
      }
    };
    const generated = [
      "compose.yml",
      "compose.gate.yml",
      ".werkmeister/agent-state.json",
      // SW-487: per-session hook records and stored notices.
      ".werkmeister/sessions/s-1.json",
      // SW-532: OpenCode chat text.
      ".werkmeister/opencode-live/s-1.jsonl",
      ".werkmeister/notices.json",
      ".werkmeister/last-exec",
      ".werkmeister/gate-running",
      ".werkmeister/starts.json",
      // SW-777: the stage.done marker.
      ".werkmeister/stage-done/02_spec",
      // SW-476: held wakes, before (SW-418) and since (SW-444) one file per session.
      ".werkmeister/wake-nudge.json",
      ".werkmeister/wake-nudge-s-1.json",
      ".werkmeister/wake-nudge-s-1.json.123-456.claimed",
      // SW-1137: agent_state runtime files and writeAtomic leftovers.
      ".werkmeister/last-stop.json",
      ".werkmeister/paused.json",
      ".werkmeister/resume-nudge.json",
      ".werkmeister/waiting.json",
      ".werkmeister/waiting.json.123.tmp",
      // SW-1273: the pr status lock and the jit standards gate's per-session state.
      ".werkmeister/pr-status.lock",
      ".werkmeister/.gate/s-1.json",
      // SW-1535: the gate manifest holds this machine's paths.
      ".werkmeister/standards.json",
      // SW-1533: holds the workspace token on harness: cursor.
      ".cursor/mcp.json",
    ];
    assert.deepEqual(ignored(generated), generated);
    // SW-401: the gate and pr-open logs belong on the record.
    assert.deepEqual(
      ignored([
        ".werkmeister/gate-app-test-api.log",
        ".werkmeister/pr-open.log",
        // SW-1091: their folder since.
        ".werkmeister/logs/gate-app-test-api.log",
        ".werkmeister/logs/pr-open.log",
        // SW-1273: the gate retry counters stay on the record (SW-778, SW-1001).
        ".werkmeister/gate-runs-app",
        ".werkmeister/gate-runs",
      ]),
      [],
    );
    assert.deepEqual(
      ignored([
        ".claude/settings.json",
        ".werkmeister/claude-permissions.json",
        ".werkmeister/workspace.yml",
      ]),
      [],
    );
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("a record commit never takes a held wake, so the next one shows no deletion (SW-476)", () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "record-wake-"));
  const git = (...a) =>
    execFileSync("git", ["-C", ws, "-c", "user.email=t@t", "-c", "user.name=t", ...a], {
      encoding: "utf8",
    });
  const wakes = [
    ".werkmeister/wake-nudge-s-1.json",
    ".werkmeister/wake-nudge-s-1.json.123-456.claimed",
  ];
  try {
    git("init", "-q");
    writeWorkspaceGitignore(ws, ["sandbox"]);
    fs.mkdirSync(path.join(ws, ".werkmeister"));
    for (const f of wakes) fs.writeFileSync(path.join(ws, f), '{"message":"A"}\n');
    git("add", "-A");
    git("commit", "-qm", "record");
    assert.deepEqual(git("ls-files", ".werkmeister").trim(), "", "not committed");
    for (const f of wakes) fs.rmSync(path.join(ws, f)); // delivered
    assert.equal(git("status", "--short"), "", "no deletion on the next record commit");
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("an older workspace with a committed held wake has it untracked on up (SW-476)", async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "record-wake-old-"));
  const git = (...a) => execFileSync("git", ["-C", ws, ...a], { encoding: "utf8" });
  try {
    git("init", "-q");
    fs.mkdirSync(path.join(ws, ".werkmeister"));
    fs.writeFileSync(path.join(ws, ".werkmeister/wake-nudge.json"), "{}\n");
    fs.writeFileSync(path.join(ws, ".werkmeister/wake-nudge-s-1.json"), "{}\n");
    fs.writeFileSync(path.join(ws, ".werkmeister/workspace.yml"), "name: x\n");
    git("add", "-A");
    git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "old init");
    await withRecordWorktree(ws, () => {
      ensureGeneratedIgnored(ws);
      assert.equal(
        git("status", "--short"),
        "D  .werkmeister/wake-nudge-s-1.json\nD  .werkmeister/wake-nudge.json\n?? .gitignore\n",
      );
    });
    assert.ok(fs.existsSync(path.join(ws, ".werkmeister/wake-nudge-s-1.json")), "kept on disk");
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("an older workspace gets the rules on up, and compose.yml is untracked", async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "record-old-"));
  const git = (...a) => execFileSync("git", ["-C", ws, ...a], { encoding: "utf8" });
  try {
    git("init", "-q");
    fs.writeFileSync(path.join(ws, ".gitignore"), "/sandbox/\n/.env\n/.env.*\n");
    fs.writeFileSync(path.join(ws, "compose.yml"), "services: {}\n");
    git("add", "-A");
    git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "old init");
    await withRecordWorktree(ws, () => {
      ensureGeneratedIgnored(ws);
      assert.equal(git("status", "--short"), " M .gitignore\nD  compose.yml\n");
      assert.ok(fs.existsSync(path.join(ws, "compose.yml")), "kept on disk");
      const gitignore = fs.readFileSync(path.join(ws, ".gitignore"), "utf8");
      ensureGeneratedIgnored(ws);
      assert.equal(fs.readFileSync(path.join(ws, ".gitignore"), "utf8"), gitignore, "idempotent");
    });
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("up's settings refresh is a no-op after a fresh init", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "record-init-"));
  const std = fs.mkdtempSync(path.join(os.tmpdir(), "record-std-"));
  try {
    execFileSync("git", ["init", "-q", root]);
    fs.mkdirSync(path.join(root, ".werkmeister"));
    fs.writeFileSync(
      path.join(root, ".werkmeister", "workspace.yml"),
      "task: Record test\nwork_type: bug\nfeature: rec\nautonomous: true\ncontext_strategy: icm\n",
    );
    const settings = () => fs.readFileSync(path.join(root, ".claude", "settings.json"), "utf8");
    await withSandboxHome(
      async () => {
        await withReporter(collectingReporter(), () => initWorkspace({}, root, { build: false }));
        // SW-1091: pr-rules.md redirects into logs/, and a shell redirect makes no folder.
        assert.ok(fs.statSync(path.join(root, ".werkmeister", "logs")).isDirectory());
        const afterInit = settings();
        withReporter(collectingReporter(), () => strategyById("icm").refresh(root));
        assert.equal(settings(), afterInit);
      },
      { config: `overrides:\n  standards_dir: ${std}\n` },
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(std, { recursive: true, force: true });
  }
});

// SW-356: the rule set can grow between init and up (SW-231 added the built-CLI
// rule), so up's refresh is not always a no-op. What it rewrites must be
// committed, the way init commits, or the record branch is left dirty.
test("rules added since init are committed on up, not left dirty", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "record-up-"));
  const git = (...a) => execFileSync("git", ["-C", root, ...a], { encoding: "utf8" });
  try {
    git("init", "-q");
    git("config", "user.email", "t@t");
    git("config", "user.name", "t");
    fs.mkdirSync(path.join(root, ".werkmeister"));
    fs.mkdirSync(path.join(root, ".claude"));
    fs.writeFileSync(
      path.join(root, ".werkmeister", "workspace.yml"),
      "task: Record test\nwork_type: bug\nfeature: rec\ncontext_strategy: icm\n",
    );
    // What an init before SW-231 left: no built-CLI rule and no record of one.
    fs.writeFileSync(path.join(root, ".claude", "settings.json"), "{}\n");
    git("add", "-A");
    git("commit", "-qm", "old init");
    await withRecordWorktree(root, () => {
      withReporter(collectingReporter(), () => refreshWorkspaceSettings(root));
      assert.equal(git("status", "--porcelain"), "");
      assert.equal(
        git("show", "--name-only", "--format=", "HEAD"),
        ".claude/settings.json\n.werkmeister/claude-permissions.json\n",
      );
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
