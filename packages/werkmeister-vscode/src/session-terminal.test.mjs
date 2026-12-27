// SW-1609: Open terminal and Continue attach to the workspace's tmux session instead of starting a second Claude.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import { registerHooks } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, test } from "node:test";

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
registerHooks({
  resolve: (specifier, context, next) =>
    specifier === "vscode"
      ? {
          url: "data:text/javascript,export const window = globalThis.vscodeWindow; export class ThemeIcon {}",
          shortCircuit: true,
        }
      : next(specifier, context),
});
const { focusSessionTerminal } = await import("../out/harness/claude/terminals.js");
const { disposeTerminals } = await import("../out/terminal.js");

/** A tmux with one session of this name; like the real one it takes `=name` as an exact match. */
function fakeTmux(session) {
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(
    path.join(bin, "tmux"),
    `#!/bin/sh\necho "$*" >>"${t}/calls.log"\n[ "$*" = "has-session -t =${session}" ] && exit 0\necho "can't find session" >&2\nexit 1\n`,
    { mode: 0o755 },
  );
}
const tmuxCalls = () => fs.readFileSync(path.join(t, "calls.log"), "utf8").trim();
const sent = () => vscodeWindow.terminals.map((term) => term.sent);

beforeEach(() => {
  vscodeWindow.terminals = [];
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
