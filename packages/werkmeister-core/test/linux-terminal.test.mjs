// SW-1580: off macOS, core opens a session in tmux; on macOS it still uses osascript and open.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, test } from "node:test";

const t = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "linux-terminal-")));
const bin = path.join(t, "bin");
const log = path.join(t, "calls.log");
const ws = path.join(t, "features", "my.ws");
const saved = { platform: process.platform, env: { ...process.env } };
fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
fs.writeFileSync(path.join(ws, ".werkmeister/workspace.yml"), "feature: f1\n");
fs.writeFileSync(path.join(ws, ".env"), "FEATURE=f1\n");

process.env.WERKMEISTER_WORKSPACES_ROOT = path.join(t, "features");
process.env.HOME = t;
// It wins over HOME, so openStart would write in the real home.
delete process.env.WERKMEISTER_CONFIG_FILE;
const { followLogsInTerminal, openStart, resumeClaudeInTerminal, tmuxSessionPids } = await import(
  "../dist/sandbox.js"
);
const { tmuxSessionName } = await import("../dist/tmux_command.js");

const setPlatform = (value) => Object.defineProperty(process, "platform", { value });
function fake(name, body) {
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, name), `#!/bin/bash\necho "${name} $*" >>"${log}"\n${body}\n`, {
    mode: 0o755,
  });
}
const calls = (name) =>
  fs
    .readFileSync(log, "utf8")
    .split("\n")
    .filter((l) => l.startsWith(`${name} `));

beforeEach(() => {
  fs.rmSync(bin, { recursive: true, force: true });
  fs.writeFileSync(log, "");
  process.env.PATH = `${bin}:${saved.env.PATH}`;
  // The tmux server may have been started by another Claude session.
  process.env.CLAUDECODE = "1";
  process.env.CLAUDE_CODE_PLUGIN_DIRS = "/p";
  for (const n of ["osascript", "open"]) fake(n, "");
  // Runs its command in the foreground, as tmux would in the session.
  fake(
    "tmux",
    '[ "$1" = -V ] && exit; while [ "$1" != bash ]; do shift; done; exec "$@" </dev/null',
  );
  fake("claude", `echo "ran in $PWD [\${CLAUDECODE-unset} $CLAUDE_CODE_PLUGIN_DIRS]" >>"${log}"`);
  fake("werkmeister", "");
  setPlatform("linux");
});
after(() => {
  setPlatform(saved.platform);
  process.env = saved.env;
  fs.rmSync(t, { recursive: true, force: true });
});

for (const launcher of ["terminal", "vscode"])
  test(`linux: a resume runs in tmux and returns the attach command (${launcher})`, async () => {
    const r = await resumeClaudeInTerminal("my.ws", undefined, true, 'it\'s "$HOME"', launcher);
    assert.deepEqual(r, {
      path: ws,
      sessionId: null,
      launcher: "terminal",
      attach: "tmux attach -t '=my_ws'",
    });
    assert.match(calls("tmux")[1], /^tmux new-session -d -s my_ws bash /);
    assert.match(calls("claude")[0], /it's "\$HOME"$/);
    assert.deepEqual(calls("ran"), [`ran in ${ws} [unset /p]`]);
    assert.deepEqual([...calls("osascript"), ...calls("open")], []);
  });

const startFiles = () => fs.readdirSync(path.join(t, ".werkmeister", "scheduler", "starts"));

test("linux: a wave start runs in tmux with Remote Control, and leaves no prompt behind (SW-1763)", async () => {
  const config = path.join(ws, ".werkmeister", "workspace.yml");
  const before = fs.readFileSync(config, "utf8");
  // Over tmux's 16 KB limit on a command.
  const model = `it's "$HOME" ${"x".repeat(20_000)} end`;
  fs.writeFileSync(config, `${before}model: ${JSON.stringify(model)}\n`);
  try {
    assert.deepEqual(await openStart(ws, "vscode"), {
      where: "in tmux",
      attach: "tmux attach -t '=my_ws'",
    });
  } finally {
    fs.writeFileSync(config, before);
  }
  const started = calls("claude")[0];
  assert.match(started, /--remote-control my\.ws /);
  assert.ok(!started.includes("--resume"), "a new session");
  assert.match(fs.readFileSync(log, "utf8"), /it's "\$HOME" x{20000} end /);
  assert.deepEqual(calls("ran"), [`ran in ${ws} [unset /p]`]);
  assert.deepEqual([...calls("osascript"), ...calls("open")], []);
  assert.deepEqual(startFiles(), []);
});

test("linux: a wave start on a codex workspace runs codex with its token (SW-1763)", async () => {
  const config = path.join(ws, ".werkmeister", "workspace.yml");
  const token = path.join(ws, ".werkmeister", "token");
  const before = fs.readFileSync(config, "utf8");
  fs.writeFileSync(config, `${before}harness: codex\n`);
  fs.writeFileSync(token, "tok-1\n");
  fake("codex", `echo "ran in $PWD with $WERKMEISTER_MCP_TOKEN" >>"${log}"`);
  try {
    await openStart(ws, "terminal");
  } finally {
    fs.writeFileSync(config, before);
    fs.rmSync(token);
  }
  assert.deepEqual(calls("ran"), [`ran in ${ws} with tok-1`]);
});

test("linux: a wave start whose tmux is slow to answer counts as opened (SW-1763)", async () => {
  fake("tmux", '[ "$1" = -V ] && exit; exec sleep 60');
  process.env.WERKMEISTER_OPEN_TIMEOUT_MS = "5000";
  try {
    assert.equal((await openStart(ws, "terminal")).attach, "tmux attach -t '=my_ws'");
  } finally {
    delete process.env.WERKMEISTER_OPEN_TIMEOUT_MS;
  }
  assert.deepEqual(startFiles(), ["my.ws.command"], "its session may still run it");
});

test("linux: a tmux that fails or hangs isn't called missing (SW-1763)", async () => {
  process.env.WERKMEISTER_OPEN_TIMEOUT_MS = "500";
  try {
    for (const body of ["exit 1", "exec sleep 60"]) {
      fake("tmux", body);
      await assert.rejects(openStart(ws, "terminal"), (e) => {
        assert.match(e.message, /^Could not open a terminal: .*tmux -V/);
        assert.doesNotMatch(e.message, /not installed/);
        return true;
      });
    }
  } finally {
    delete process.env.WERKMEISTER_OPEN_TIMEOUT_MS;
  }
});

test("a tmux session name keeps only letters, digits, _ and - (SW-1763)", () => {
  // tmux runs #(...) in a session name as a shell command.
  assert.equal(tmuxSessionName("a.b:c#(touch x)-1_é"), "a_b_c__touch_x_-1__");
});

test("linux without tmux: a wave start fails with its name, and leaves no prompt behind (SW-1763)", async () => {
  process.env.PATH = path.join(t, "empty");
  await assert.rejects(openStart(ws, "terminal"), /tmux is not installed\. Install it/);
  assert.deepEqual(startFiles(), []);
});

test("linux: following logs runs in its own tmux session", async () => {
  assert.deepEqual(await followLogsInTerminal("my.ws"), {
    feature: "f1",
    attach: "tmux attach -t '=f1-logs'",
  });
  assert.deepEqual(calls("werkmeister"), ["werkmeister feature logs f1"]);
});

// A tmux server the daemon starts would sit in the daemon's own service, and die with it at each restart.
test("linux: under systemd, the daemon starts tmux in its own scope and without its own variables", async () => {
  Object.assign(process.env, { WERKMEISTER_DAEMON_SUPERVISOR: "systemd", PORT: "1", HOST: "h" });
  fake("systemd-run", 'while [ "$1" != tmux ]; do shift; done; exec "$@"');
  fake(
    "claude",
    `echo "env [\${WERKMEISTER_DAEMON_SUPERVISOR-unset} \${PORT-unset} \${HOST-unset}]" >>"${log}"`,
  );
  try {
    await resumeClaudeInTerminal("my.ws", undefined, true);
  } finally {
    for (const k of ["WERKMEISTER_DAEMON_SUPERVISOR", "PORT", "HOST"]) delete process.env[k];
  }
  assert.match(calls("systemd-run")[0], /^systemd-run --user --scope --quiet tmux new-session /);
  assert.deepEqual(calls("env"), ["env [unset unset unset]"]);
});

test("linux: a session whose command fails stays open on a shell, so its error can be read", async () => {
  fake("claude", "exit 1");
  // The shell it falls back to: stdin is empty here, so it ends at once.
  fs.writeFileSync(path.join(t, ".bash_profile"), `echo "shell opened" >>"${log}"\n`);
  try {
    await resumeClaudeInTerminal("my.ws", undefined, true);
    assert.equal(calls("shell").length, 2, "the session's login shell, then the one left open");
    // Ctrl-C ends the logs with 130: a normal end, and a leftover shell would block the next Logs.
    fake("werkmeister", "exit 130");
    await followLogsInTerminal("my.ws");
    assert.equal(calls("shell").length, 3, "only the login shell");
  } finally {
    fs.rmSync(path.join(t, ".bash_profile"));
  }
});

test("linux without tmux: the error names it", async () => {
  process.env.PATH = path.join(t, "empty");
  await assert.rejects(
    resumeClaudeInTerminal("my.ws", undefined, true),
    /tmux is not installed\. Install it/,
  );
});

test("linux: a tmux session of that name is left alone, and the error says how to attach", async () => {
  fake("tmux", '[ "$1" = -V ] && exit; echo "duplicate session: my_ws" >&2; exit 1');
  await assert.rejects(
    resumeClaudeInTerminal("my.ws", undefined, true),
    /duplicate session: my_ws\. It is still open.*type exit there.*: tmux attach -t '=my_ws'$/,
  );
});

test("a tmux session's pids are its panes' and clients', by its exact name; none when tmux fails (SW-1748)", async () => {
  fake("tmux", "printf '12\\n34\\n'");
  assert.deepEqual(await tmuxSessionPids("my.ws"), [12, 34]);
  assert.deepEqual(calls("tmux"), [
    "tmux list-panes -s -t =my_ws: -F #{pane_pid} ; list-clients -t =my_ws: -F #{client_pid}",
  ]);
  fake("tmux", "exit 1");
  assert.deepEqual(await tmuxSessionPids("my.ws"), []);
});

test("macOS: osascript for a terminal, open for VS Code, never tmux", async () => {
  setPlatform("darwin");
  assert.deepEqual(await resumeClaudeInTerminal("my.ws", undefined, true, undefined, "terminal"), {
    path: ws,
    sessionId: null,
    launcher: "terminal",
  });
  assert.deepEqual(calls("osascript"), [
    `osascript -e tell application "Terminal" to do script "cd '${ws}' && claude" ` +
      '-e tell application "Terminal" to activate',
  ]);
  const vs = await resumeClaudeInTerminal("my.ws", undefined, true, undefined, "vscode");
  assert.equal(vs.launcher, "vscode");
  assert.deepEqual(calls("open"), [
    "open vscode://jbbz.werkmeister-vscode/claude?workspace=my.ws&mode=new",
  ]);
  assert.deepEqual(calls("tmux"), []);
});
