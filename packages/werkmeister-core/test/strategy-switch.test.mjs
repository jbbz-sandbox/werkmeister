// Switching context_strategy leaves the old layer in place with a warning;
// --prune-context deletes only what git can restore, and never a path the new
// strategy also owns. Controller ruling P3: there is no `previous` local —
// initWorkspace checks every OTHER registered strategy's owned paths after
// strategy.init runs, since the value read at init start is already the new one.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { decide } from "../dist/gate.js";
import {
  buildPreToolUseGateEntry,
  buildPrGuardEntry,
  buildSessionStartEntry,
  ICM_SESSION_START_COMMAND,
  workspaceAllowRules,
  workspaceDenyRules,
} from "../dist/harness/claude/hooks_gen.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { leftoverPaths, reportLeftovers, strategyById } from "../dist/strategies/index.js";
import { initWorkspace } from "../dist/workspace_init.js";
import {
  asRecordWorktree,
  pinWerkmeisterRoot,
  withAgentState,
  withRecordWorktree,
  withSandboxHome,
} from "./fixtures.mjs";

pinWerkmeisterRoot();

const jit = strategyById("jit");
const icm = strategyById("icm");

function write(root, rel, body = "x\n") {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), body);
}

function jitWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "switch-"));
  const git = (...a) => execFileSync("git", ["-C", root, ...a], { stdio: "pipe" });
  git("init", "-q");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  write(root, "CLAUDE.md");
  write(root, ".claude/skills/w9r-research/SKILL.md");
  write(root, ".claude/skills/mine/SKILL.md");
  write(root, ".claude/agents/w9r-researcher.md");
  write(root, ".claude/settings.json", "{}\n");
  git("add", "-A");
  git("commit", "-qm", "init");
  write(root, ".claude/agents/w9r-researcher.md", "edited\n"); // dirty
  write(root, ".werkmeister/notes/001-handoff-x.md"); // untracked
  return root;
}

test("leftovers are the old layer's existing paths minus the new layer's", () => {
  const root = jitWorkspace();
  try {
    assert.deepEqual(leftoverPaths(root, jit, icm), [
      ".claude/settings.json",
      ".claude/skills/w9r-research",
      ".claude/agents/w9r-researcher.md",
      ".werkmeister/notes",
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("without prune: one warning, nothing deleted", async () => {
  const root = jitWorkspace();
  try {
    const c = collectingReporter();
    await withReporter(c, async () => reportLeftovers(root, jit, icm, false));
    assert.match(
      c.text(),
      /jit layer still present: .*\.claude\/skills\/w9r-research.*--prune-context/,
    );
    assert.ok(fs.existsSync(path.join(root, ".claude", "skills", "w9r-research")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("prune deletes tracked clean paths only", async () => {
  const root = jitWorkspace();
  try {
    const c = collectingReporter();
    await withRecordWorktree(root, () =>
      withReporter(c, async () => reportLeftovers(root, jit, icm, true)),
    );
    assert.ok(!fs.existsSync(path.join(root, ".claude", "skills", "w9r-research")));
    assert.ok(!fs.existsSync(path.join(root, ".claude", "settings.json")));
    assert.ok(fs.existsSync(path.join(root, ".claude", "skills", "mine", "SKILL.md")), "not jit's");
    assert.equal(
      fs.readFileSync(path.join(root, ".claude", "agents", "w9r-researcher.md"), "utf8"),
      "edited\n",
    );
    assert.ok(
      fs.existsSync(path.join(root, ".werkmeister", "notes", "001-handoff-x.md")),
      "untracked kept",
    );
    assert.ok(fs.existsSync(path.join(root, "CLAUDE.md")), "icm owns it too");
    assert.match(c.text(), /Kept \.claude\/agents\/w9r-researcher\.md/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("not a git repo: prune keeps everything", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "switch-nogit-"));
  try {
    write(root, ".claude/skills/w9r-research/SKILL.md");
    await withReporter(collectingReporter(), async () => reportLeftovers(root, jit, icm, true));
    assert.ok(fs.existsSync(path.join(root, ".claude", "skills", "w9r-research", "SKILL.md")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// A fresh init of either strategy must not warn about the other: nothing it
// writes today happens to match the other's ownedPaths globs.
test("fresh icm workspace has no jit leftovers", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "switch-fresh-icm-"));
  try {
    // The gate's files belong to both, so --prune-context never deletes them (SW-1535).
    write(root, ".werkmeister/standards.json", "{}\n");
    write(root, ".werkmeister/.gate/s.json");
    write(root, "CLAUDE.md");
    write(root, "CONTEXT.md");
    write(root, "BRIEF.md");
    write(root, "_shared/standards.md");
    write(root, "stages/research/output/.gitkeep");
    assert.deepEqual(leftoverPaths(root, jit, icm), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("fresh jit workspace has no icm leftovers", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "switch-fresh-jit-"));
  try {
    write(root, "CLAUDE.md");
    write(root, ".claude/settings.json", "{}\n");
    write(root, ".claude/skills/w9r-research/SKILL.md");
    write(root, ".claude/agents/w9r-researcher.md");
    write(root, ".werkmeister/notes/001-handoff-x.md");
    write(root, ".werkmeister/standards.json", "{}\n");
    write(root, ".werkmeister/.gate/manifest.json");
    assert.deepEqual(leftoverPaths(root, icm, jit), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const STANDARD =
  '---\ndomain: comments\nuniversal: 1\napplies_to:\n  - "**/*"\nphase: [implement]\nsummary: why\n---\n\n# Comments\n';

// Init-level: jit -> icm via workspace.yml edit + rerun. Controller ruling P3's
// scenario — the field read at the start of the second run is already "icm",
// so the leftover check has to walk every OTHER registered strategy rather
// than compare against a `previous` local.
async function jitThenSwitchToIcm(root, std) {
  const git = (...a) => execFileSync("git", ["-C", root, ...a], { stdio: "pipe" });
  git("init", "-q");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");

  fs.mkdirSync(path.join(root, ".werkmeister"));
  fs.writeFileSync(
    path.join(root, ".werkmeister", "workspace.yml"),
    "task: Switch test\nwork_type: feature\n",
  );

  await withSandboxHome(
    async () => withReporter(collectingReporter(), () => initWorkspace({}, root)),
    {
      config: `overrides:\n  standards_dir: ${std}\n`,
    },
  );

  git("add", "-A");
  git("commit", "-qm", "jit init");

  const yml = fs.readFileSync(path.join(root, ".werkmeister", "workspace.yml"), "utf8");
  fs.writeFileSync(
    path.join(root, ".werkmeister", "workspace.yml"),
    yml.replace(/context_strategy:.*\n/, "") + "context_strategy: icm\n",
  );
}

test("initWorkspace warns about jit leftovers after a workspace.yml switch to icm", async () => {
  const std = fs.mkdtempSync(path.join(os.tmpdir(), "switch-init-std-"));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "switch-init-ws-"));
  try {
    await jitThenSwitchToIcm(root, std);

    const c = collectingReporter();
    await withSandboxHome(async () => withReporter(c, () => initWorkspace({}, root)), {
      config: `overrides:\n  standards_dir: ${std}\n`,
    });
    assert.match(c.text(), /jit layer still present: .*\.claude\/skills\/w9r-.*--prune-context/);
    assert.ok(fs.existsSync(path.join(root, ".claude", "skills")), "not pruned without the flag");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(std, { recursive: true, force: true });
  }
});

// icm.init ends by calling its own refresh(), so a jit->icm switch replaces
// jit's SessionStart/PreToolUse hooks and gate manifest immediately, without --prune-context.
// Otherwise those hooks stay live until the next `up`, and SessionStart's
// `skills check || skills sync` would then run icm's sync over hand-edited
// stage contracts.
test("initWorkspace after a switch to icm replaces jit's managed hooks even without prune", async () => {
  const std = fs.mkdtempSync(path.join(os.tmpdir(), "switch-init-std3-"));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "switch-init-ws3-"));
  try {
    // jit writes a gate manifest only when the tree has a module.
    write(std, "comments/STANDARD.md", STANDARD);
    await jitThenSwitchToIcm(root, std);

    const settingsPath = path.join(root, ".claude", "settings.json");
    const before = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    assert.ok(
      before.hooks?.SessionStart || before.hooks?.PreToolUse,
      "jit hooks present before the switch",
    );
    // SW-1535: with icm's gate live, jit's phase_gate would deny every edit for want of a note.
    const manifest = path.join(root, ".werkmeister", "standards.json");
    assert.ok(JSON.parse(fs.readFileSync(manifest, "utf8")).phase_gate, "jit's phase gate");

    await withSandboxHome(
      async () => withReporter(collectingReporter(), () => initWorkspace({}, root)),
      { config: `overrides:\n  standards_dir: ${std}\n` },
    );

    // One gate hook and one SessionStart, icm's; the PR guard and allow rules stay — and the
    // leftover skills/agents (not pruned) stay untouched.
    assert.equal(decide(root, "s1", path.join(root, "repo", "a.ts")), null, "no jit gate left");
    const after = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
    assert.deepEqual(
      after,
      {
        hooks: await withAgentState({
          SessionStart: [buildSessionStartEntry(ICM_SESSION_START_COMMAND)],
          PreToolUse: [buildPreToolUseGateEntry(), buildPrGuardEntry()],
        }),
        permissions: { allow: workspaceAllowRules(root), deny: workspaceDenyRules(root) },
        model: "opus", // SW-577: init always records the default-tier model
      },
      "icm's hooks and the allow rules, nothing of jit's",
    );
    assert.ok(
      fs.existsSync(path.join(root, ".claude", "skills")),
      "unrelated jit leftovers untouched",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(std, { recursive: true, force: true });
  }
});

test("initWorkspace --prune-context removes tracked jit leftovers after a switch to icm", async () => {
  const std = fs.mkdtempSync(path.join(os.tmpdir(), "switch-init-std2-"));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "switch-init-ws2-"));
  try {
    await jitThenSwitchToIcm(root, std);

    const c = collectingReporter();
    asRecordWorktree(root, path.join(std, "repos"));
    await withSandboxHome(
      async () => withReporter(c, () => initWorkspace({ prune_context: true }, root)),
      {
        config: `overrides:\n  standards_dir: ${std}\npaths:\n  workspaces_root: ${path.dirname(root)}\n  repos_root: ${path.join(std, "repos")}\n`,
      },
    );
    assert.ok(
      !fs.existsSync(path.join(root, ".claude", "skills", "w9r-research")),
      "jit-tracked skills pruned",
    );
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(root, ".claude", "settings.json"), "utf8")),
      {
        hooks: await withAgentState({
          SessionStart: [buildSessionStartEntry(ICM_SESSION_START_COMMAND)],
          PreToolUse: [buildPreToolUseGateEntry(), buildPrGuardEntry()],
        }),
        permissions: { allow: workspaceAllowRules(root), deny: workspaceDenyRules(root) },
        model: "opus", // SW-577: init always records the default-tier model
      },
      "jit-tracked settings pruned; icm wrote back only its own hooks and the allow rules",
    );
    assert.ok(
      !fs.existsSync(path.join(root, ".claude", "agents", "w9r-researcher.md")),
      "jit-tracked agent pruned",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(std, { recursive: true, force: true });
  }
});
