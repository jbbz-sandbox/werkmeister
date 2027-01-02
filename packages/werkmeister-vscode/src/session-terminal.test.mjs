// SW-1609: Open terminal and Continue attach to the workspace's tmux session instead of starting a second Claude.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import { registerHooks } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, beforeEach, test } from "node:test";

const t = fs.mkdtempSync(path.join(os.tmpdir(), "session-terminal-"));
const bin = path.join(t, "bin");
const ws = { name: "sw-1.my:ws", path: path.join(t, "sw-1.my:ws") };
fs.mkdirSync(path.join(ws.path, ".werkmeister"), { recursive: true });
fs.writeFileSync(path.join(ws.path, ".werkmeister/workspace.yml"), "feature: f1\n");
const savedEnv = { ...process.env };
process.env.HOME = t;

// VS Code provides `vscode` only inside its extension host.
const listener = () => ({ dispose() {} });
globalThis.vscodeWindow = {
  terminals: [],
  warnings: [],
  errors: [],
  showWarningMessage: async (text, ...buttons) => {
    vscodeWindow.warnings.push(text);
    return buttons[0];
  },
  showErrorMessage: (text) => vscodeWindow.errors.push(text),
  registerUriHandler: (handler) => {
    vscodeWindow.open = (uri) => {
      const u = new URL(uri);
      return handler.handleUri({ path: u.pathname, query: u.search.slice(1) });
    };
    return listener();
  },
  onDidEndTerminalShellExecution: listener,
  onDidCloseTerminal: listener,
  createTerminal(options) {
    const term = {
      name: options.name,
      cwd: options.cwd,
      exitStatus: undefined,
      processId: Promise.resolve(undefined),
      sent: [],
      shown: 0,
      sendText: (text) => term.sent.push(text),
      show: () => term.shown++,
      dispose() {},
    };
    vscodeWindow.terminals.push(term);
    return term;
  },
};
const FAKES = {
  vscode:
    "export const window = globalThis.vscodeWindow; export class ThemeIcon {}; export const env = { clipboard: { writeText: async (text) => { globalThis.copied = text; } } };",
  // Core looks for a session without a record with the host's own ps and lsof, whatever PATH says.
  "werkmeister-core": `export * from "${import.meta.resolve("werkmeister-core")}"; export const sessionLive = () => globalThis.unrecorded();`,
  "werkmeister-core/budget_status":
    "export const sessionsFull = (dir) => globalThis.sessionsFull(dir);",
};
registerHooks({
  resolve: (specifier, context, next) =>
    FAKES[specifier]
      ? { url: `data:text/javascript,${FAKES[specifier]}`, shortCircuit: true }
      : next(specifier, context),
});
const { focusSessionTerminal, registerClaudeUriHandler, startWorkTerminal } = await import(
  "../out/harness/claude/terminals.js"
);
registerClaudeUriHandler();
const { disposeTerminals } = await import("../out/terminal.js");

/**
 * A tmux with one session of this name; like the real one it takes `=name` as an exact match, and `=name:` where the
 * target is a pane. *pids* are the session's panes and attached clients; without them, listing those fails.
 */
function fakeTmux(session, pids) {
  const list = pids
    ? `case "$*" in "list-panes -s -t =${session}: "*) printf '%s\\n' ${pids.join(" ")}; exit 0;; esac\n`
    : "";
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(
    path.join(bin, "tmux"),
    `#!/bin/sh\necho "$*" >>"${t}/calls.log"\n[ "$*" = "has-session -t =${session}" ] && exit 0\n${list}echo "can't find session" >&2\nexit 1\n`,
    { mode: 0o755 },
  );
}
const tmuxCalls = () => fs.readFileSync(path.join(t, "calls.log"), "utf8").trim();
const sent = () => vscodeWindow.terminals.map((term) => term.sent);

beforeEach(() => {
  vscodeWindow.terminals = [];
  vscodeWindow.warnings = [];
  vscodeWindow.errors = [];
  globalThis.copied = undefined;
  globalThis.unrecorded = async () => null;
  fs.rmSync(path.join(ws.path, ".werkmeister/sessions"), { recursive: true, force: true });
  fs.rmSync(bin, { recursive: true, force: true });
  fs.writeFileSync(path.join(t, "calls.log"), "");
  // Only the fake: the host may have a tmux of its own.
  process.env.PATH = bin;
});
after(() => {
  disposeTerminals();
  process.env = savedEnv;
  fs.rmSync(t, { recursive: true, force: true });
});

test("a live tmux session is attached to, and a second press brings that terminal forward", async () => {
  fakeTmux("sw-1_my_ws");
  await focusSessionTerminal(ws);
  assert.deepEqual(sent(), [["tmux attach -t '=sw-1_my_ws'"]]);
  await focusSessionTerminal(ws);
  assert.equal(vscodeWindow.terminals.length, 1);
  assert.equal(vscodeWindow.terminals[0].shown, 2);
});

test("two quick presses open one terminal", async () => {
  fakeTmux("sw-1_my_ws");
  await Promise.all([focusSessionTerminal(ws), focusSessionTerminal(ws)]);
  assert.deepEqual(sent(), [["tmux attach -t '=sw-1_my_ws'"]]);
});

test("no tmux session of that name: Continue starts as before", async () => {
  fakeTmux("sw-1_my_ws-logs");
  await focusSessionTerminal(ws);
  assert.deepEqual(sent(), [["claude --continue"]]);
  assert.equal(tmuxCalls(), "has-session -t =sw-1_my_ws");
});

test("tmux not installed: Continue starts as before", async () => {
  await focusSessionTerminal(ws);
  assert.deepEqual(sent(), [["claude --continue"]]);
});

// SW-496: focus and resume links show the terminal the session runs in, by the rules Continue follows.

const SHELL = 101;
const URI = "vscode://jbbz.werkmeister-vscode";
const q = `workspace=${encodeURIComponent(ws.name)}`;
const focusLink = `${URI}/focus?${q}`;
const resumeLink = `${URI}/claude?${q}&mode=resume&session=s-1`;

const stub = (name, body) => {
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
};
/** A `ps` whose table is *rows*, `[pid, ppid, args]`; any one pid asked about by name is a claude. */
function fakePs(...rows) {
  const table = path.join(t, "ps.txt");
  fs.writeFileSync(table, rows.map((r) => `${r.join(" ")}\n`).join(""));
  stub("ps", `case "$*" in *comm=*) echo claude;; *) /bin/cat '${table}';; esac`);
}
/** What a hook records for a running session; this test's own pid is one that is alive. */
function recordSession(id = "s-1", pid = process.pid, extra = {}) {
  const dir = path.join(ws.path, ".werkmeister/sessions");
  fs.mkdirSync(dir, { recursive: true });
  const now = new Date().toISOString();
  fs.writeFileSync(
    path.join(dir, `${id}.json`),
    JSON.stringify({ status: "idle", at: now, last: now, pid, ...extra }),
  );
}
/** A terminal already open in the window, whose shell is SHELL. */
function openTab(name = ws.name, extra = {}) {
  const tab = vscodeWindow.createTerminal({ name });
  return Object.assign(tab, { processId: Promise.resolve(SHELL) }, extra);
}
before(() => {
  process.env.WERKMEISTER_WORKSPACES_ROOT = t;
});

test("focus link: the tab of that name with a running session comes forward, and no second one opens", async () => {
  fakePs([200, SHELL, "claude --continue"]);
  const tab = openTab();
  await vscodeWindow.open(focusLink);
  assert.deepEqual(vscodeWindow.errors, []);
  assert.equal(tab.shown, 1);
  assert.equal(vscodeWindow.terminals.length, 1);
});

test("a renamed tab is found by the session's process", async () => {
  recordSession();
  fakePs([process.pid, SHELL, "claude"]);
  const other = openTab("zsh", { processId: Promise.resolve(102) });
  const tab = openTab("my own name");
  await vscodeWindow.open(focusLink);
  assert.deepEqual([other.shown, tab.shown], [0, 1]);
  assert.equal(vscodeWindow.terminals.length, 2);
});

test("a session with no recorded pid is found by its tab's folder", async () => {
  fakePs([200, SHELL, "claude"]);
  globalThis.unrecorded = async () => "a harness process in the workspace";
  const cwd = { shellIntegration: { cwd: { fsPath: ws.path } } };
  const plain = openTab("zsh", { ...cwd, processId: Promise.resolve(102) });
  const tab = openTab("zsh", cwd);
  await vscodeWindow.open(focusLink);
  assert.deepEqual([plain.shown, tab.shown], [0, 1]);
  assert.equal(vscodeWindow.terminals.length, 2);
});

test("a Codex workspace: nothing running opens a tab, and a running codex gets its tab shown", async () => {
  const codex = { name: "sw-2-codex", path: path.join(t, "sw-2-codex") };
  fs.mkdirSync(path.join(codex.path, ".werkmeister"), { recursive: true });
  fs.writeFileSync(path.join(codex.path, ".werkmeister/workspace.yml"), "harness: codex\n");
  fakePs([200, SHELL, "node /opt/bin/codex resume --last"]);
  const tab = openTab("codex sw-2-codex");
  await focusSessionTerminal(codex);
  assert.equal(tab.shown, 1);
  fakePs();
  await focusSessionTerminal(codex);
  assert.equal(tab.shown, 1);
  assert.match(sent()[1][0], / codex /);
});

test("a session started from a shell inside the tab's shell is found", async () => {
  recordSession();
  fakePs([150, SHELL, "bash"], [process.pid, 150, "claude"]);
  const tab = openTab("my own name");
  await focusSessionTerminal(ws);
  assert.equal(tab.shown, 1);
  assert.deepEqual(vscodeWindow.warnings, []);
});

test("a tab that runs the session itself, with no shell around it, is found", async () => {
  recordSession();
  fakePs([process.pid, 1, "claude"]);
  const tab = openTab("my own name", { processId: Promise.resolve(process.pid) });
  await focusSessionTerminal(ws);
  assert.equal(tab.shown, 1);
  assert.deepEqual(vscodeWindow.warnings, []);
});

for (const program of ["claude", "codex", "opencode", "grok"])
  test(`a tab running ${program} counts as running`, async () => {
    fakePs([200, SHELL, `/opt/bin/${program} --continue`]);
    const tab = openTab();
    await focusSessionTerminal(ws);
    assert.equal(tab.shown, 1);
    assert.equal(vscodeWindow.terminals.length, 1);
  });

test("Claude quit in a tab Continue opened: a minute later, a new tab opens", async (ctx) => {
  fakePs();
  await focusSessionTerminal(ws);
  vscodeWindow.terminals[0].processId = Promise.resolve(SHELL);
  const later = Date.now() + 60_000;
  ctx.mock.method(Date, "now", () => later);
  await focusSessionTerminal(ws);
  assert.deepEqual(sent(), [["claude --continue"], ["claude --continue"]]);
  assert.equal(vscodeWindow.terminals[0].shown, 1);
});

test("closing the unsent-message warning leaves the clipboard alone", async (ctx) => {
  fakePs([200, SHELL, "claude"]);
  openTab();
  ctx.mock.method(vscodeWindow, "showWarningMessage", async (text) => {
    vscodeWindow.warnings.push(text);
  });
  await vscodeWindow.open(`${resumeLink}&prompt=go+on`);
  assert.match(vscodeWindow.warnings.join(), /the message was not sent/);
  assert.equal(globalThis.copied, undefined);
});

test("a ps that hangs doesn't hold the press", { timeout: 15_000 }, async () => {
  stub("ps", "exec /bin/sleep 60");
  const tab = openTab();
  await focusSessionTerminal(ws);
  assert.equal(tab.shown, 1);
});

test("a tab just opened, its shell still starting, is not taken for an ended one", async () => {
  fakePs();
  await focusSessionTerminal(ws);
  vscodeWindow.terminals[0].processId = Promise.resolve(SHELL);
  await focusSessionTerminal(ws);
  assert.deepEqual(sent(), [["claude --continue"]]);
  assert.equal(vscodeWindow.terminals[0].shown, 2);
});

test("a tab attached to tmux counts as running, long after it opened", async (ctx) => {
  fakeTmux("sw-1_my_ws");
  fakePs([200, SHELL, "tmux attach -t =sw-1_my_ws"]);
  await focusSessionTerminal(ws);
  vscodeWindow.terminals[0].processId = Promise.resolve(SHELL);
  const later = Date.now() + 60_000;
  ctx.mock.method(Date, "now", () => later);
  await focusSessionTerminal(ws);
  assert.equal(vscodeWindow.terminals.length, 1);
  assert.equal(vscodeWindow.terminals[0].shown, 2);
});

test("a tab of that name whose shell pid is unknown counts as running", async () => {
  fakePs();
  const tab = openTab(ws.name, { processId: Promise.resolve(undefined) });
  await focusSessionTerminal(ws);
  assert.equal(tab.shown, 1);
  assert.equal(vscodeWindow.terminals.length, 1);
});

test("a recorded session elsewhere: another claude at the workspace's folder is not taken for it", async () => {
  recordSession();
  fakePs([process.pid, 999, "claude"], [200, SHELL, "claude"]);
  const tab = openTab("zsh", { shellIntegration: { cwd: { fsPath: ws.path } } });
  await focusSessionTerminal(ws);
  assert.equal(tab.shown, 0);
  assert.match(vscodeWindow.warnings.join(), /running outside/);
});

test("focus link with nothing running continues the last session", async () => {
  fakePs();
  await vscodeWindow.open(focusLink);
  assert.deepEqual(vscodeWindow.errors, []);
  assert.deepEqual(sent(), [["claude --continue"]]);
});

test("a tab whose session has exited to its shell is left alone, and a new one opens", async () => {
  fakePs([200, SHELL, "vim notes.md"], [201, 999, "claude"]);
  const tab = openTab();
  await focusSessionTerminal(ws);
  assert.equal(tab.shown, 0);
  assert.deepEqual(sent(), [[], ["claude --continue"]]);
});

test("a session running outside this window's terminals: a warning, and nothing starts", async () => {
  recordSession();
  fakePs([process.pid, 999, "claude"]);
  const exited = openTab();
  assert.equal(await focusSessionTerminal(ws), "running");
  assert.equal(exited.shown, 0);
  assert.equal(vscodeWindow.terminals.length, 1);
  assert.match(vscodeWindow.warnings.join(), /already has a session running outside/);
});

test("resume link with the session running: its tab is shown, and the unsent message can be copied", async () => {
  recordSession();
  fakePs([process.pid, SHELL, "claude"]);
  const tab = openTab();
  await vscodeWindow.open(resumeLink);
  assert.equal(tab.shown, 1);
  assert.deepEqual(vscodeWindow.warnings, []);
  await vscodeWindow.open(`${resumeLink}&prompt=go+on`);
  assert.equal(tab.shown, 2);
  assert.deepEqual(sent(), [[]]);
  assert.match(vscodeWindow.warnings.join(), /running, so the message was not sent/);
  assert.equal(globalThis.copied, "go on");
});

test("resume link for another session than the running one: its tab is shown, and a warning says so", async () => {
  recordSession();
  fakePs([process.pid, SHELL, "claude"]);
  const tab = openTab();
  await vscodeWindow.open(resumeLink.replace("s-1", "s-2"));
  assert.equal(tab.shown, 1);
  assert.deepEqual(sent(), [[]]);
  assert.match(vscodeWindow.warnings.join(), /so session s-2 was not opened\./);
  assert.equal(globalThis.copied, undefined);
});

test("two sessions running: a resume link shows the tab of the one it asks for", async () => {
  recordSession();
  recordSession("s-2", 300);
  fakePs([process.pid, SHELL, "claude"], [300, 102, "claude"]);
  const first = openTab();
  const second = openTab(ws.name, { processId: Promise.resolve(102) });
  await vscodeWindow.open(resumeLink.replace("s-1", "s-2"));
  assert.deepEqual([first.shown, second.shown], [0, 1]);
  assert.deepEqual(vscodeWindow.warnings, []);
  await vscodeWindow.open(resumeLink);
  assert.deepEqual([first.shown, second.shown], [1, 1]);
  assert.deepEqual(vscodeWindow.warnings, []);
});

test("two sessions running, the one asked for outside this window: the other's tab, and a warning", async () => {
  recordSession();
  recordSession("s-2", 300);
  fakePs([process.pid, SHELL, "claude"], [300, 999, "claude"]);
  const tab = openTab();
  await vscodeWindow.open(resumeLink.replace("s-1", "s-2"));
  assert.equal(tab.shown, 1);
  assert.match(vscodeWindow.warnings.join(), /so session s-2 was not opened\./);
});

test("the session asked for is outside this window and a second, read-only one is in it: a warning says so", async () => {
  recordSession();
  recordSession("s-2", 300, { held: "s-1" });
  fakePs([process.pid, 999, "claude"], [300, SHELL, "claude"]);
  const tab = openTab();
  await vscodeWindow.open(resumeLink);
  assert.equal(tab.shown, 1);
  assert.match(vscodeWindow.warnings.join(), /so session s-1 was not opened\./);
});

test("a crashed session's pid, reused by another program in a tab, is not taken for it", async () => {
  recordSession();
  recordSession("s-2", 300);
  fakePs([300, SHELL, "vim"], [process.pid, 102, "claude"]);
  const other = openTab("zsh");
  const tab = openTab(ws.name, { processId: Promise.resolve(102) });
  await vscodeWindow.open(resumeLink.replace("s-1", "s-2"));
  assert.deepEqual([other.shown, tab.shown], [0, 1]);
  assert.match(vscodeWindow.warnings.join(), /so session s-2 was not opened\./);
});

test("when ps fails, nothing says that a session with a recorded pid was not opened", async () => {
  fakeTmux("sw-1_my_ws");
  recordSession();
  recordSession("s-2", 300);
  stub("ps", 'case "$*" in *comm=*) echo claude;; *) exit 1;; esac');
  await vscodeWindow.open(resumeLink.replace("s-1", "s-2"));
  assert.deepEqual(sent(), [["tmux attach -t '=sw-1_my_ws'"]]);
  assert.deepEqual(vscodeWindow.warnings, []);
});

test("a tab found by name may run the session asked for, so nothing says it was not opened", async () => {
  recordSession();
  fakePs([process.pid, 999, "claude"], [200, SHELL, "claude"]);
  const tab = openTab();
  await vscodeWindow.open(resumeLink.replace("s-1", "s-2"));
  assert.equal(tab.shown, 1);
  assert.deepEqual(vscodeWindow.warnings, []);
});

test("resume link for another session than tmux's: the warning comes only when the one asked for is not running", async () => {
  fakeTmux("sw-1_my_ws");
  recordSession();
  fakePs([process.pid, 999, "claude"], [300, 999, "claude"]);
  await vscodeWindow.open(resumeLink.replace("s-1", "s-2"));
  assert.match(vscodeWindow.warnings.join(), /so session s-2 was not opened\./);
  vscodeWindow.terminals = [];
  vscodeWindow.warnings = [];
  recordSession("s-2", 301); // no such process
  await vscodeWindow.open(resumeLink.replace("s-1", "s-2"));
  assert.match(vscodeWindow.warnings.join(), /so session s-2 was not opened\./);
  vscodeWindow.terminals = [];
  vscodeWindow.warnings = [];
  recordSession("s-2", 300);
  await vscodeWindow.open(resumeLink.replace("s-1", "s-2"));
  assert.deepEqual(sent(), [["tmux attach -t '=sw-1_my_ws'"]]);
  assert.deepEqual(vscodeWindow.warnings, []);
});

// SW-1748: two session records in one workspace.

const LONG_AGO = new Date(Date.now() - 25 * 60 * 60_000).toISOString();
const silent = { status: "busy", at: LONG_AGO, last: LONG_AGO };

test("the session asked for is in tmux and another's tab is open: a new tab attaches, with no warning", async () => {
  fakeTmux("sw-1_my_ws", [300]);
  recordSession();
  recordSession("s-2", 300);
  fakePs([process.pid, SHELL, "claude"], [400, 1, "tmux new-session -d"], [300, 400, "claude"]);
  const tab = openTab();
  await vscodeWindow.open(resumeLink.replace("s-1", "s-2"));
  assert.equal(tab.shown, 0);
  assert.deepEqual(sent(), [[], ["tmux attach -t '=sw-1_my_ws'"]]);
  assert.deepEqual(vscodeWindow.warnings, []);
});

test("the session asked for is in tmux and a tab is attached to it: that tab is shown, with no warning", async () => {
  fakeTmux("sw-1_my_ws", [300, 200]);
  recordSession();
  recordSession("s-2", 300);
  fakePs(
    [process.pid, SHELL, "claude"],
    [400, 1, "tmux new-session -d"],
    [300, 400, "claude"],
    [200, 102, "tmux attach"],
  );
  const tab = openTab();
  const attached = openTab("zsh", { processId: Promise.resolve(102) });
  await vscodeWindow.open(resumeLink.replace("s-1", "s-2"));
  assert.deepEqual([tab.shown, attached.shown], [0, 1]);
  assert.equal(vscodeWindow.terminals.length, 2);
  assert.deepEqual(vscodeWindow.warnings, []);
});

test("two quick resume links for a session in tmux open one terminal", async () => {
  fakeTmux("sw-1_my_ws", [300]);
  recordSession();
  recordSession("s-2", 300);
  fakePs([process.pid, SHELL, "claude"], [400, 1, "tmux new-session -d"], [300, 400, "claude"]);
  const tab = openTab();
  const link = resumeLink.replace("s-1", "s-2");
  await Promise.all([vscodeWindow.open(link), vscodeWindow.open(link)]);
  assert.equal(tab.shown, 0);
  assert.deepEqual(sent(), [[], ["tmux attach -t '=sw-1_my_ws'"]]);
});

test("a tab whose attach to the asked session's tmux just ended is not shown: a new one attaches", async () => {
  fakeTmux("sw-1_my_ws", [300]);
  recordSession("s-2", 300);
  fakePs([400, 1, "tmux new-session -d"], [300, 400, "claude"]);
  const link = resumeLink.replace("s-1", "s-2");
  await vscodeWindow.open(link);
  vscodeWindow.terminals[0].exitStatus = { code: 1 };
  await vscodeWindow.open(link);
  assert.equal(vscodeWindow.terminals[0].shown, 1);
  assert.equal(vscodeWindow.terminals.length, 2);
});

test("another workspace's tab, just opened, is not taken for the one attaching to the asked session", async () => {
  fakeTmux("sw-1_my_ws", [300]);
  recordSession("s-2", 300);
  fakePs([400, 1, "tmux new-session -d"], [300, 400, "claude"]);
  const other = { name: "sw-9-other", path: path.join(t, "sw-9-other") };
  fs.mkdirSync(other.path);
  await focusSessionTerminal(other);
  await vscodeWindow.open(resumeLink.replace("s-1", "s-2"));
  assert.deepEqual(sent(), [["claude --continue"], ["tmux attach -t '=sw-1_my_ws'"]]);
});

test("the tab attached to the asked session's tmux also holds another session: no warning", async () => {
  fakeTmux("sw-1_my_ws", [300, 200]);
  recordSession();
  recordSession("s-2", 300);
  fakePs(
    [process.pid, SHELL, "claude"],
    [400, 1, "tmux new-session -d"],
    [300, 400, "claude"],
    [200, SHELL, "tmux attach"],
  );
  const tab = openTab();
  await vscodeWindow.open(resumeLink.replace("s-1", "s-2"));
  assert.equal(tab.shown, 1);
  assert.deepEqual(vscodeWindow.warnings, []);
});

test("the asked session crashed and vim in tmux has its pid: the other's tab, and a warning", async () => {
  fakeTmux("sw-1_my_ws", [300]);
  recordSession();
  recordSession("s-2", 300);
  fakePs([process.pid, SHELL, "claude"], [400, 1, "tmux new-session -d"], [300, 400, "vim"]);
  const tab = openTab();
  await vscodeWindow.open(resumeLink.replace("s-1", "s-2"));
  assert.equal(tab.shown, 1);
  assert.match(vscodeWindow.warnings.join(), /so session s-2 was not opened\./);
});

test("ps can't list processes: whether the tab shown runs another session is unknown, so no warning", async () => {
  recordSession();
  stub("ps", 'case "$*" in *comm=*) echo claude;; *) exit 1;; esac');
  const tab = openTab(ws.name, { processId: Promise.resolve(process.pid) });
  await vscodeWindow.open(resumeLink.replace("s-1", "s-2"));
  assert.equal(tab.shown, 1);
  assert.deepEqual(vscodeWindow.warnings, []);
});

for (const [when, pids] of [
  ["in some other tmux session", [500]],
  ["in tmux, which can't list its panes", undefined],
])
  test(`the session asked for is ${when}: the other's tab, and a warning`, async () => {
    fakeTmux("sw-1_my_ws", pids);
    recordSession();
    recordSession("s-2", 300);
    fakePs([process.pid, SHELL, "claude"], [400, 1, "tmux new-session -d"], [300, 400, "claude"]);
    const tab = openTab();
    await vscodeWindow.open(resumeLink.replace("s-1", "s-2"));
    assert.match(tmuxCalls(), /^list-panes /m);
    assert.equal(tab.shown, 1);
    assert.match(vscodeWindow.warnings.join(), /so session s-2 was not opened\./);
  });

test("the tab shown runs another session, busy but silent for a day: a warning says so", async () => {
  recordSession("s-1", process.pid, silent);
  fakePs([process.pid, SHELL, "claude"]);
  const tab = openTab();
  await vscodeWindow.open(resumeLink.replace("s-1", "s-2"));
  assert.equal(tab.shown, 1);
  assert.match(vscodeWindow.warnings.join(), /so session s-2 was not opened\./);
});

test("the session asked for is busy but silent for a day: its own tab is shown", async () => {
  recordSession();
  recordSession("s-2", 300, silent);
  fakePs([process.pid, SHELL, "claude"], [300, 102, "claude"]);
  const first = openTab();
  const second = openTab(ws.name, { processId: Promise.resolve(102) });
  await vscodeWindow.open(resumeLink.replace("s-1", "s-2"));
  assert.deepEqual([first.shown, second.shown], [0, 1]);
  assert.deepEqual(vscodeWindow.warnings, []);
});

test("another crashed session's pid, reused by a program in the tab shown, brings no warning", async () => {
  recordSession("s-1", 300);
  fakePs([300, SHELL, "vim"], [200, SHELL, "claude"]);
  const table = path.join(t, "ps.txt");
  stub("ps", `case "$*" in *comm=*) echo vim;; *) /bin/cat '${table}';; esac`);
  const tab = openTab();
  await vscodeWindow.open(resumeLink.replace("s-1", "s-2"));
  assert.equal(tab.shown, 1);
  assert.deepEqual(vscodeWindow.warnings, []);
});

test("resume link for another session, with a message: one warning says both, and the message can be copied", async () => {
  recordSession();
  fakePs([process.pid, SHELL, "claude"]);
  const tab = openTab();
  await vscodeWindow.open(`${resumeLink.replace("s-1", "s-2")}&prompt=go+on`);
  assert.equal(tab.shown, 1);
  assert.deepEqual(vscodeWindow.warnings, [
    `werkmeister: ${ws.name} already has a session running, so session s-2 was not opened and the message was not sent.`,
  ]);
  assert.equal(globalThis.copied, "go on");
});

test("continue link while a session runs: its tab is shown, and only an unsent message brings a warning", async () => {
  recordSession();
  fakePs([process.pid, SHELL, "claude"]);
  const tab = openTab();
  const link = `${URI}/claude?${q}&mode=continue`;
  await vscodeWindow.open(link);
  assert.equal(tab.shown, 1);
  assert.deepEqual(vscodeWindow.warnings, []);
  await vscodeWindow.open(`${link}&prompt=go+on`);
  assert.deepEqual(sent(), [[]]);
  assert.match(vscodeWindow.warnings.join(), /running, so the message was not sent\./);
});

test("resume link while a session of unknown id runs: it may be that one, so nothing says it was not opened", async () => {
  fakePs([200, SHELL, "opencode"]);
  const tab = openTab();
  await vscodeWindow.open(resumeLink);
  assert.equal(tab.shown, 1);
  assert.deepEqual(vscodeWindow.warnings, []);
});

test("a session with no recorded pid and no tab of its own: a warning, and nothing starts", async () => {
  globalThis.unrecorded = async () => "running";
  fakePs([200, 999, "claude"]);
  await focusSessionTerminal(ws);
  assert.deepEqual(sent(), []);
  assert.match(vscodeWindow.warnings.join(), /running outside/);
});

test("resume link with a message, the session outside this window: nothing starts, and it can be copied", async () => {
  recordSession();
  fakePs([process.pid, 999, "claude"]);
  await vscodeWindow.open(`${resumeLink}&prompt=go+on`);
  assert.deepEqual(sent(), []);
  assert.match(vscodeWindow.warnings.join(), /running outside.*the message was not sent/);
  assert.equal(globalThis.copied, "go on");
});

test("resume link with a message, the session in tmux: a tab attaches, and the message can be copied", async () => {
  fakeTmux("sw-1_my_ws");
  recordSession();
  fakePs([process.pid, 999, "claude"]);
  await vscodeWindow.open(`${resumeLink}&prompt=go+on`);
  assert.deepEqual(sent(), [["tmux attach -t '=sw-1_my_ws'"]]);
  assert.match(vscodeWindow.warnings.join(), /the message was not sent/);
  assert.equal(globalThis.copied, "go on");
});

test("resume link with nothing running: a new tab gets the session and the message", async () => {
  fakePs();
  await vscodeWindow.open(`${resumeLink}&prompt=go+on`);
  assert.deepEqual(sent(), [["claude --resume s-1 'go on'"]]);
  assert.deepEqual(vscodeWindow.warnings, []);
});

test("a new-session link opens a second tab beside a running one", async () => {
  fakePs([200, SHELL, "claude"]);
  const tab = openTab();
  await vscodeWindow.open(`${URI}/claude?${q}&mode=new`);
  assert.equal(tab.shown, 0);
  assert.deepEqual(sent(), [[], ["claude"]]);
});

test("when ps fails, a tab of that name counts as running", async () => {
  stub("ps", "exit 1");
  const tab = openTab();
  await focusSessionTerminal(ws);
  assert.equal(tab.shown, 1);
  assert.equal(vscodeWindow.terminals.length, 1);
});

test("focus link for an unknown workspace: an error, and no tab", async () => {
  await vscodeWindow.open(`${URI}/focus?workspace=nope`);
  assert.match(vscodeWindow.errors.join(), /No workspace named "nope"/);
  assert.equal(vscodeWindow.terminals.length, 0);
});

test("a search for a running session that hangs doesn't hold the press", {
  timeout: 15_000,
}, async () => {
  fakePs();
  globalThis.unrecorded = () => new Promise(() => {});
  await focusSessionTerminal(ws);
  assert.deepEqual(sent(), [["claude --continue"]]);
});

test("a terminal that never reports its pid doesn't hold the press", {
  timeout: 15_000,
}, async () => {
  fakePs();
  openTab("zsh", { processId: new Promise(() => {}) });
  await focusSessionTerminal(ws);
  assert.deepEqual(sent(), [[], ["claude --continue"]]);
});

// SW-1485: ▶ Start work past budget.sessions warns; the person's start still goes ahead.
for (const [when, count, want] of [
  [
    "at the session limit warns",
    async () => ({ live: 4, limit: 4 }),
    [
      "werkmeister: 4 of 4 sessions are already running (budget.sessions): this start goes over the limit.",
    ],
  ],
  ["under it doesn't warn", async () => null, []],
  [
    "whose count fails doesn't warn",
    async () => {
      throw new Error("no workspaces root");
    },
    [],
  ],
  ["whose count hangs doesn't warn", () => new Promise(() => {}), []],
])
  test(`Start work ${when}, and still starts`, { timeout: 15_000 }, async () => {
    const asked = [];
    globalThis.sessionsFull = (dir) => {
      asked.push(dir);
      return count();
    };
    await startWorkTerminal(ws);
    assert.deepEqual(asked, [ws.path]);
    assert.deepEqual(vscodeWindow.warnings, want);
    assert.equal(sent().length, 1);
    assert.match(sent()[0][0], /^claude .*start the run/s);
  });
