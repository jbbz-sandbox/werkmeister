// icm.refresh installs icm's hooks (standards gate, its session-start reset, PR guard),
// replacing the JIT-managed entries a jit workspace or a pre-strategy `up` left.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import {
  buildPreToolUseGateEntry,
  buildPrGuardEntry,
  buildSessionStartEntry,
  ICM_SESSION_START_COMMAND,
  PRE_TOOL_USE_GATE_COMMAND,
  SESSION_START_COMMAND,
  workspaceAllowRules,
  workspaceDenyRules,
} from "../dist/harness/claude/hooks_gen.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { strategyById } from "../dist/strategies/index.js";
import { withAgentState } from "./fixtures.mjs";

const icm = strategyById("icm");
const HAND = { hooks: [{ type: "command", command: "echo mine" }] };
// What every refresh installs (SW-1535): the gate, its reset at session start, and the PR guard.
const ICM_HOOKS = {
  SessionStart: [buildSessionStartEntry(ICM_SESSION_START_COMMAND)],
  PreToolUse: [buildPreToolUseGateEntry(), buildPrGuardEntry()],
};

function workspace(settings) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "icm-refresh-"));
  fs.mkdirSync(path.join(root, ".claude"));
  fs.mkdirSync(path.join(root, ".werkmeister", ".gate"), { recursive: true });
  fs.writeFileSync(path.join(root, ".werkmeister", ".gate", "s.json"), "{}");
  fs.writeFileSync(
    path.join(root, ".claude", "settings.json"),
    typeof settings === "string" ? settings : JSON.stringify(settings),
  );
  return root;
}

async function refresh(root) {
  const c = collectingReporter();
  await withReporter(c, async () => icm.refresh(root));
  return c.text();
}

test("keeps the hand-added hook and the gate's state, replaces jit's hooks", async () => {
  const root = workspace({
    hooks: {
      SessionStart: [HAND, { hooks: [{ type: "command", command: SESSION_START_COMMAND }] }],
      PreToolUse: [
        { matcher: "Edit|Write", hooks: [{ type: "command", command: PRE_TOOL_USE_GATE_COMMAND }] },
      ],
    },
  });
  try {
    await refresh(root);
    const settings = JSON.parse(
      fs.readFileSync(path.join(root, ".claude", "settings.json"), "utf8"),
    );
    assert.deepEqual(settings, {
      hooks: await withAgentState({
        ...ICM_HOOKS,
        SessionStart: [HAND, ...ICM_HOOKS.SessionStart],
      }),
      permissions: {
        allow: workspaceAllowRules(root, false),
        deny: workspaceDenyRules("", false),
      },
    });
    // `feature up` mid-session must not deny what the session already got.
    assert.ok(fs.existsSync(path.join(root, ".werkmeister", ".gate", "s.json")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("only JIT hooks: icm's replace them, with no skills sync at session start", async () => {
  const root = workspace({
    hooks: { SessionStart: [{ hooks: [{ type: "command", command: SESSION_START_COMMAND }] }] },
  });
  try {
    await refresh(root);
    const settings = JSON.parse(
      fs.readFileSync(path.join(root, ".claude", "settings.json"), "utf8"),
    );
    assert.deepEqual(settings, {
      hooks: await withAgentState(ICM_HOOKS),
      permissions: {
        allow: workspaceAllowRules(root, false),
        deny: workspaceDenyRules("", false),
      },
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("unparseable settings.json is left untouched", async () => {
  const root = workspace("{ not json");
  try {
    await refresh(root);
    assert.equal(
      fs.readFileSync(path.join(root, ".claude", "settings.json"), "utf8"),
      "{ not json",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a workspace with no .claude/ gets icm's hooks and the allow rules, once", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "icm-refresh-"));
  try {
    await refresh(root);
    await refresh(root);
    const settings = JSON.parse(
      fs.readFileSync(path.join(root, ".claude", "settings.json"), "utf8"),
    );
    assert.deepEqual(settings, {
      hooks: await withAgentState(ICM_HOOKS),
      permissions: {
        allow: workspaceAllowRules(root, false),
        deny: workspaceDenyRules("", false),
      },
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// icm.init now calls refresh() itself at the end (a jit->icm switch without
// --prune-context otherwise leaves jit's hooks live until the next `up`,
// which would then run icm's sync over hand-edited stage contracts). That
// must stay silent on a clean workspace, or every icm init would print noise.
test("refresh on a clean workspace (no .claude, no .gate) logs nothing", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "icm-refresh-clean-"));
  try {
    fs.mkdirSync(path.join(root, ".werkmeister"));
    fs.writeFileSync(path.join(root, ".werkmeister", "workspace.yml"), "context_strategy: icm\n");
    const log = await refresh(root);
    assert.equal(log, "");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
