// The PR guard is the one layer that holds whichever skill fires: inside a
// workspace, `gh pr create` and the GitHub MCP's create tool are denied.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { AUTONOMOUS_DENY, GIT_OPTION_DENY } from "../dist/harness/autonomous_deny.js";
import { decide, findRecordRoot, opensPr } from "../dist/pr_guard.js";

function workspace() {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "pr-guard-"));
  fs.mkdirSync(path.join(ws, ".werkmeister"));
  fs.writeFileSync(path.join(ws, ".werkmeister", "workspace.yml"), "feature: f\n");
  fs.mkdirSync(path.join(ws, "stages", "04_propose", "output"), { recursive: true });
  // A code worktree carries its own .werkmeister/ (the registry fragment).
  fs.mkdirSync(path.join(ws, "app", ".werkmeister"), { recursive: true });
  fs.writeFileSync(path.join(ws, "app", ".werkmeister", "services.yaml"), "services: {}\n");
  return ws;
}

const bash = (cwd, command) => ({ cwd, tool_name: "Bash", tool_input: { command } });

test("findRecordRoot skips a code worktree's own .werkmeister/", () => {
  const ws = workspace();
  try {
    assert.equal(findRecordRoot(path.join(ws, "app")), ws);
    assert.equal(findRecordRoot(os.tmpdir()), null);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("denies gh pr create from the root and from a code worktree, pointing at werkmeister pr open", () => {
  const ws = workspace();
  try {
    for (const cwd of [ws, path.join(ws, "app")]) {
      const reason = decide(bash(cwd, 'cd app && gh pr create --title "x" --body y'));
      assert.match(reason ?? "", /only through `werkmeister pr open`/);
      assert.match(reason, /`stages\/04_propose\/output\/`/);
      assert.match(
        reason,
        /Rules: `docs\/workspace-lifecycle\.md in the werkmeister repo`/,
        "no rules file yet",
      );
    }
    fs.mkdirSync(path.join(ws, "_shared"));
    fs.writeFileSync(path.join(ws, "_shared", "pr-rules.md"), "x");
    assert.match(decide(bash(ws, "gh pr create")), /Rules: `_shared\/pr-rules\.md`/);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("denies the GitHub MCP create_pull_request", () => {
  const ws = workspace();
  try {
    assert.ok(decide({ cwd: ws, tool_name: "mcp__github__create_pull_request", tool_input: {} }));
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("a spike's deny names its last stage's output (SW-83)", () => {
  const ws = workspace();
  try {
    fs.rmSync(path.join(ws, "stages", "04_propose"), { recursive: true });
    fs.mkdirSync(path.join(ws, "stages", "01_questions"));
    fs.mkdirSync(path.join(ws, "stages", "02_findings"));
    assert.match(decide(bash(ws, "gh pr create")) ?? "", /`stages\/02_findings\/output\/`/);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("opensPr: a real invocation at a statement start (SW-83)", () => {
  for (const cmd of [
    "gh pr create",
    'cd app && gh pr create --title "x" --body y',
    "GH_TOKEN=x gh pr create --fill",
    "env GH_TOKEN=x gh pr create",
    "(cd app; gh pr create)",
    "url=$(gh pr create --fill)",
    "git push || gh pr create",
    "  gh  pr  create",
    "if true; then gh pr create; fi",
    "cat <<'EOF' > notes.md\ngh pr create\nEOF\ngh pr create --fill",
    "cat <<EOF\nEOF\ngh pr create",
    "cat <<<x; gh pr create",
  ])
    assert.equal(opensPr(cmd), true, cmd);
});

test("opensPr: the phrase in quotes, a heredoc body or a pattern is not a call (SW-83)", () => {
  for (const cmd of [
    'gh issue create --title t --body "the guard blocks gh pr create in quotes"',
    "gh issue create --body 'run gh pr create; it fails'",
    "gh issue create --body-file - <<'EOF'\nThe PR guard matched:\ngh pr create\nEOF",
    "cat <<-EOF > x.md\n\tgh pr create\n\tEOF",
    'grep -rn "gh pr create" src',
    "echo 'gh pr create' | wc -c",
    'echo "a \\" gh pr create"',
    "gh pr view 9 && gh pr list",
    "sandbox pr open",
  ])
    assert.equal(opensPr(cmd), false, cmd);
});

test("allows other commands, and everything outside a workspace", () => {
  const ws = workspace();
  try {
    assert.equal(decide(bash(ws, "gh pr view 9 && gh pr list")), null);
    assert.equal(decide(bash(ws, "sandbox pr open")), null);
    assert.equal(decide(bash(os.tmpdir(), "gh pr create")), null);
    assert.equal(decide({}), null);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

// SW-1752: Claude Code's own refusal never says which text a deny rule matched. A hook's reason is shown instead of it.
const withDeny = (deny, run) => {
  const ws = workspace();
  try {
    fs.mkdirSync(path.join(ws, ".claude"));
    fs.writeFileSync(
      path.join(ws, ".claude", "settings.json"),
      JSON.stringify({ permissions: { deny } }),
    );
    // OpenCode sends no permission_mode, and never gets these rules.
    run((command, mode = { permission_mode: "auto" }) => decide({ ...bash(ws, command), ...mode }));
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
};

test("SW-1752: a refused git command gets a reason that names the matched text", () =>
  withDeny(AUTONOMOUS_DENY, (reasonFor) => {
    for (const [cmd, text] of [
      ['git commit -m "explain the --config flag"', "--config"],
      ["git grep -c -e '--config' -- package.json", "--config"],
      ["cd app && git log -1 && git grep -e '--config'", "--config"],
      ['git commit -m "why --pathspec-from-file is denied"', "--pathspec-fr"],
      ["echo a; for f in a; do git log --grep='--output-logs'; done", "--output"],
      // A loop, subshell or substitution makes Claude Code match the whole line too, turbo's option included.
      ["git log -1 | cat; for f in a; do turbo run build --output-logs=$f; done", "--output"],
      ["git log -1 && (turbo run build --output-logs=none) | tail -n 3", "--output"],
      ['git log -1 "$(echo HEAD)" && turbo run build --output-logs=none', "--output"],
      ["git log -1; { turbo run build --output-logs=none; }", "--output"],
      ["git commit -m \"$(cat <<'EOF'\nwhy --output-logs\nEOF\n)\"", "--output"],
      ["echo \"$(git log --grep='--output-logs')\"", "--output"],
      ["CI=1 git log --grep='--output-logs'", "--output"],
      ["timeout 5 git log --grep='--output-logs'", "--output"],
      ["git diff --output=x", "--output"],
      ["git -C app add --pathspec-fr=/x", "--pathspec-fr"],
      ["git --config-env=a=B log", "--config"],
    ])
      assert.ok(reasonFor(cmd)?.includes(`\`${text}\``), cmd);
    const long = reasonFor(`git commit -m "${"a ".repeat(200)}the --config flag"`);
    assert.match(long, /a the --config flag/);
    // `git * --config*` doesn't match the first mention, which has no space before it.
    const twice = `git commit -m "drop --grep=--config ${"a ".repeat(100)}the --config flag"`;
    assert.match(reasonFor(twice), /a the --config flag/);
    assert.ok(long.length < 600, "a long command is cut around the match");
  }));

test("SW-1752: the hook refuses no git command the deny rules let through", () => {
  withDeny(AUTONOMOUS_DENY, (reasonFor) => {
    for (const cmd of [
      "git log -1 && turbo run build --output-logs=none",
      "turbo run build --output-logs=none && git log -1",
      "git log -1\nturbo run build --output-logs=none",
      "git log -1 2>&1 | tail -n 1 && turbo run build --output-logs=none 2>&1 | tail -n 3",
      "echo a; for f in a; do git log -1; turbo run build --output-logs=$f; done",
      "git log -1; if true; then turbo run build --output-logs=none; fi",
      "git log -1; while false; do turbo run build --output-logs=none; done",
      "echo a; (git log -1); turbo run build --output-logs=none",
      "git hash-object --stdin <<'EOF' && (echo hi)\ntext --output-logs\nEOF",
      "git hash-object --stdin <<'END-OF' && (echo hi)\ntext --output-logs\nEND-OF",
      "git hash-object --stdin <<'END OF' && (echo hi)\ntext --output-logs\nEND OF",
      "cat <<'END OF'\ngit log -1 --grep='--output-logs'\nEND OF",
      "bash <<'EOF'\nout=$(git log -1 --grep='--output-logs')\nEOF",
      "git log -1 && x=$(cat <<'EOF'\n--output-logs\nEOF\n)",
      "git log -1 && echo \"$(cat <<'EOF'\n--output-logs\nEOF\n)\"",
      "git log --grep=\"$(cat <<'EOF'\na\nEOF\n  )\" && turbo run build --output-logs=none && git log --grep=\"$(cat <<'EOF'\nb\nEOF\n)\"",
      "git log --grep=\"$(cat <<'EOF'\nplain\nEOF\n)\" && turbo run build --output-logs=none",
      "git log -1 && (echo hi) && grep -c '$(' && cat <<'EOF'\ntext --output-logs\nEOF",
      "git log -1 \"$(echo HEAD)\" && cat <<'EOF'\ntext --output-logs\nEOF",
      "echo \"$(date)\"; bash <<'EOF'\ngit log -1 --grep=--output-logs\nEOF",
      // `git * --config*` wants a space before the flag.
      "git log -1 --grep=--config",
      "grep -e '--config' package.json",
      'git commit -m "fix config"',
    ])
      assert.equal(reasonFor(cmd), null, cmd);
    assert.equal(reasonFor('git commit -m "the --config flag"', {}), null, "OpenCode");
  });
  // An interactive workspace has no `--config` rule.
  withDeny(GIT_OPTION_DENY, (reasonFor) =>
    assert.equal(reasonFor('git commit -m "the --config flag"'), null),
  );
  for (const deny of [[], "Bash(git *--output*)", undefined])
    withDeny(deny, (reasonFor) => assert.equal(reasonFor("git diff --output=x"), null));
  const ws = workspace();
  try {
    const input = { ...bash(ws, "git diff --output=x"), permission_mode: "auto" };
    assert.equal(decide(input), null, "no settings.json");
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

// SW-1533: Grok passes its own shell tool name; docs and binary spell it differently.
test("denies gh pr create under Grok's shell tool names, allows other commands", () => {
  const ws = workspace();
  try {
    for (const tool_name of ["run_terminal_command", "run_terminal_cmd", "Shell"]) {
      const call = (command) => ({ cwd: ws, tool_name, tool_input: { command } });
      assert.ok(decide(call("gh pr create --fill")), tool_name);
      assert.equal(decide(call("ls")), null, tool_name);
    }
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

// SW-189 pinning test: Codex reports shell as Bash and MCP tools as mcp__<server>__<tool>,
// with its own extra fields, so the guard needs no Codex code path.
test("denies Codex-shaped payloads: Bash gh pr create and an MCP create_pull_request", () => {
  const ws = workspace();
  const codex = { session_id: "s", hook_event_name: "PreToolUse", turn_id: "t", model: "gpt-5" };
  try {
    assert.ok(decide({ ...codex, ...bash(ws, "gh pr create --fill"), tool_use_id: "u" }));
    assert.ok(
      decide({ ...codex, cwd: ws, tool_name: "mcp__github__create_pull_request", tool_input: {} }),
    );
    assert.equal(decide({ ...codex, ...bash(ws, "gh pr view") }), null);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});
