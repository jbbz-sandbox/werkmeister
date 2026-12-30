// The CLI carried a second copy of this walk-up in commands/notes.ts, and
// commands/skills.ts imported it from there -- the one command-to-command
// import edge in the tree. Pinned here so deleting that copy is provably safe.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { decide, findWorkspaceRoot, patchPaths } from "../dist/gate.js";

test("findWorkspaceRoot walks up to the nearest .werkmeister directory", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ws-")));
  const nested = path.join(root, "repo", "src");
  fs.mkdirSync(nested, { recursive: true });
  fs.mkdirSync(path.join(root, ".werkmeister"));

  assert.equal(findWorkspaceRoot(nested), root);
  assert.equal(findWorkspaceRoot(root), root);
});

test("findWorkspaceRoot returns null when no .werkmeister exists above start", () => {
  // Not os.tmpdir(): with-temp-home makes it HOME, where another test's ~/.werkmeister would sit above it.
  const bare = fs.realpathSync(fs.mkdtempSync("/tmp/bare-"));
  try {
    assert.equal(findWorkspaceRoot(bare), null);
  } finally {
    fs.rmSync(bare, { recursive: true, force: true });
  }
});

// SW-113: a temp config's workspace root must hide a real workspace the CLI starts inside.
test("findWorkspaceRoot with roots ignores a workspace outside them", () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roots-")));
  const real = path.join(tmp, "features", "real-ws");
  fs.mkdirSync(path.join(real, ".werkmeister"), { recursive: true });
  fs.mkdirSync(path.join(real, "sandbox", "src"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "ws"));

  assert.equal(findWorkspaceRoot(path.join(real, "sandbox", "src"), [path.join(tmp, "ws")]), null);
  assert.equal(findWorkspaceRoot(real, [path.join(tmp, "ws")]), null);
});

test("findWorkspaceRoot with roots returns the folder under the root, past a worktree's .werkmeister", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roots-")));
  const ws = path.join(root, "ws-1");
  fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
  fs.mkdirSync(path.join(ws, "sandbox", ".werkmeister"), { recursive: true });
  fs.mkdirSync(path.join(ws, "sandbox", "src"));
  fs.mkdirSync(path.join(root, "not-a-ws"));

  assert.equal(findWorkspaceRoot(path.join(ws, "sandbox", "src"), [root]), ws);
  assert.equal(findWorkspaceRoot(ws, ["/elsewhere", root]), ws);
  assert.equal(findWorkspaceRoot(root, [root]), null);
  assert.equal(findWorkspaceRoot(path.join(root, "not-a-ws"), [root]), null);
});

// SW-285: macOS mktemp gives /var/folders/…, but process.cwd() is /private/var/folders/….
test("findWorkspaceRoot with roots matches a cwd reached through a symlinked root (SW-285)", () => {
  const real = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "roots-real-")));
  const link = `${real}-link`;
  fs.symlinkSync(real, link);
  const ws = path.join(real, "fx");
  fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
  try {
    const found = findWorkspaceRoot(ws, [link]);
    assert.ok(found, "a cwd under the symlink's target is under the root");
    assert.equal(fs.realpathSync(found), ws);
  } finally {
    fs.rmSync(link);
    fs.rmSync(real, { recursive: true, force: true });
  }
});

const DECIDED = { note: "decision", status: "decided" };

function withGatedWorkspace(phaseGate, fn, { notesDir = true } = {}) {
  const ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "phase-gate-")));
  try {
    fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
    if (notesDir) fs.mkdirSync(path.join(ws, ".werkmeister", "notes"));
    const manifest = { generated_by: "test", universal: [], domains: {} };
    if (phaseGate !== undefined) manifest.phase_gate = phaseGate;
    fs.writeFileSync(path.join(ws, ".werkmeister", "standards.json"), JSON.stringify(manifest));
    return fn(ws);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
}

function note(ws, name, status, eol = "\n") {
  const type = name.split("-")[1];
  const text = ["---", `type: ${type}`, `status: ${status}`, "---", "", "body", ""].join(eol);
  fs.writeFileSync(path.join(ws, ".werkmeister", "notes", name), text);
}

const src = (ws) => path.join(ws, "repo", "src", "a.ts");

test("phase gate: no decision note denies, repeatedly, and writes no state", () => {
  withGatedWorkspace(DECIDED, (ws) => {
    for (let i = 0; i < 2; i++) {
      const reason = decide(ws, "s1", src(ws));
      assert.match(reason, /^Phase gate:/);
      assert.match(reason, /`decision`/);
    }
    assert.ok(!fs.existsSync(path.join(ws, ".werkmeister", ".gate")));
  });
});

test("phase gate: an open decision note still denies", () => {
  withGatedWorkspace(DECIDED, (ws) => {
    note(ws, "001-decision-x.md", "open");
    assert.match(decide(ws, "s1", src(ws)), /^Phase gate:/);
  });
});

test("phase gate: a decided note falls through to the standards gate", () => {
  withGatedWorkspace(DECIDED, (ws) => {
    note(ws, "001-decision-x.md", "decided");
    assert.match(decide(ws, "s1", src(ws)), /^Standards gate: invoke `w9r-implement`/);
    assert.equal(decide(ws, "s1", src(ws)), null);
  });
});

test("phase gate: a superseded note is skipped, not counted", () => {
  withGatedWorkspace(DECIDED, (ws) => {
    note(ws, "001-decision-old.md", "superseded");
    assert.match(decide(ws, "s1", src(ws)), /^Phase gate:/);
    note(ws, "002-decision-new.md", "decided");
    assert.doesNotMatch(decide(ws, "s1", src(ws)) ?? "", /Phase gate/);
  });
});

test("phase gate: edits under .werkmeister/ are never gated", () => {
  withGatedWorkspace(DECIDED, (ws) => {
    const target = path.join(ws, ".werkmeister", "notes", "002-decision-y.md");
    assert.doesNotMatch(decide(ws, "s1", target) ?? "", /Phase gate/);
  });
});

test("phase gate: no phase_gate key, or null, behaves as today", () => {
  for (const gate of [undefined, null]) {
    withGatedWorkspace(gate, (ws) => {
      assert.match(decide(ws, "s1", src(ws)), /^Standards gate: invoke `w9r-implement`/);
    });
  }
});

test("phase gate: a finding gate accepts any live finding note", () => {
  withGatedWorkspace({ note: "finding" }, (ws) => {
    assert.match(decide(ws, "s1", src(ws)), /^Phase gate:.*`finding`/s);
    note(ws, "001-finding-root-cause.md", "open");
    assert.doesNotMatch(decide(ws, "s1", src(ws)) ?? "", /Phase gate/);
  });
});

// Review Focus 2: ENOENT is "no notes yet", not "unreadable".
test("phase gate: a missing notes dir still denies", () => {
  withGatedWorkspace(
    DECIDED,
    (ws) => {
      assert.match(decide(ws, "s1", src(ws)), /^Phase gate:/);
    },
    { notesDir: false },
  );
});

// Review Focus 3.
test("phase gate: a quoted status with CRLF line endings satisfies the gate", () => {
  withGatedWorkspace(DECIDED, (ws) => {
    note(ws, "001-decision-x.md", '"decided"', "\r\n");
    assert.doesNotMatch(decide(ws, "s1", src(ws)) ?? "", /Phase gate/);
  });
});

// Review Focus 4.
test("phase gate: a path outside the workspace is not gated", () => {
  withGatedWorkspace(DECIDED, (ws) => {
    const outside = path.join(path.dirname(ws), "elsewhere", "a.ts");
    assert.doesNotMatch(decide(ws, "s1", outside) ?? "", /Phase gate/);
  });
});

test("phase gate: a dot-dot-prefixed name inside the workspace is gated", () => {
  withGatedWorkspace(DECIDED, (ws) => {
    assert.match(decide(ws, "s1", path.join(ws, "..env.ts")) ?? "", /^Phase gate:/);
  });
});

test("phase gate: a note with no frontmatter fails open", () => {
  withGatedWorkspace(DECIDED, (ws) => {
    fs.writeFileSync(
      path.join(ws, ".werkmeister", "notes", "001-decision-x.md"),
      "no frontmatter\n",
    );
    assert.doesNotMatch(decide(ws, "s1", src(ws)) ?? "", /Phase gate/);
  });
});

// SW-189: Codex edits through apply_patch, sending the patch in tool_input.command and no file_path.
const PATCH = [
  "*** Begin Patch",
  "*** Add File: .werkmeister/notes/002-decision-y.md",
  "+x",
  "*** Update File: repo/src/a.ts",
  "*** Move to: repo/src/b.ts",
  "@@",
  "-a",
  "+b",
  "*** Delete File: repo/src/a.ts",
  "*** End Patch",
].join("\n");

test("patchPaths lists each file an apply_patch body touches, once, in order", () => {
  assert.deepEqual(patchPaths(PATCH), [
    ".werkmeister/notes/002-decision-y.md",
    "repo/src/a.ts",
    "repo/src/b.ts",
  ]);
  assert.deepEqual(patchPaths("echo hi"), []);
});

const runGate = (input) =>
  execFileSync(
    process.execPath,
    ["--input-type=module", "-e", 'import { main } from "./dist/gate.js"; main();'],
    { cwd: path.join(import.meta.dirname, ".."), input: JSON.stringify(input), encoding: "utf8" },
  );

test("gate main: a Codex apply_patch is gated on the paths in the patch, relative to cwd", () => {
  withGatedWorkspace(DECIDED, (ws) => {
    const out = runGate({
      session_id: "s1",
      cwd: ws,
      hook_event_name: "PreToolUse",
      tool_name: "apply_patch",
      tool_input: { command: "*** Begin Patch\n*** Update File: repo/src/a.ts\n*** End Patch" },
      turn_id: "t1",
    });
    const deny = JSON.parse(out).hookSpecificOutput;
    assert.equal(deny.permissionDecision, "deny");
    // Without the patch paths the gate saw "" and skipped the phase gate.
    assert.match(deny.permissionDecisionReason, /^Phase gate:/);
  });
});

// SW-1533: Grok's Cursor-preset edit tools name the file in tool_input.path, not file_path.
test("gate main: an edit that names its file in path is gated like file_path", () => {
  withGatedWorkspace(DECIDED, (ws) => {
    const out = runGate({
      session_id: "s1",
      cwd: ws,
      hook_event_name: "PreToolUse",
      tool_name: "search_replace",
      tool_input: { path: src(ws) },
    });
    const deny = JSON.parse(out).hookSpecificOutput;
    assert.equal(deny.permissionDecision, "deny");
    // Without `path` the gate saw "" and skipped the phase gate.
    assert.match(deny.permissionDecisionReason, /^Phase gate:/);
    // A relative `path` is the session's, not the hook process's: runGate runs from packages/werkmeister-core.
    const rel = JSON.parse(
      runGate({
        session_id: "s1",
        cwd: ws,
        hook_event_name: "PreToolUse",
        tool_name: "search_replace",
        tool_input: { path: "repo/src/a.ts" },
      }),
    ).hookSpecificOutput;
    assert.match(rel.permissionDecisionReason, /^Phase gate:/);
  });
});

// SW-897: ~/.werkmeister is the tool's own home, not a workspace marker.
test("findWorkspaceRoot without roots never resolves HOME, which holds ~/.werkmeister", () => {
  const home = fs.realpathSync(fs.mkdtempSync("/tmp/home-"));
  const ws = path.join(home, "features", "ws");
  fs.mkdirSync(path.join(home, ".werkmeister"));
  fs.mkdirSync(path.join(home, "notes", "src"), { recursive: true });
  fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
  const was = process.env.HOME;
  process.env.HOME = home;
  try {
    assert.equal(findWorkspaceRoot(path.join(home, "notes", "src")), null);
    assert.equal(findWorkspaceRoot(home), null);
    assert.equal(findWorkspaceRoot(path.join(ws, "repo")), ws);
  } finally {
    process.env.HOME = was;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// SW-1535: icm's manifest: the deny carries the standards themselves, read from their own files.
function withIcmGate(fn) {
  const ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "icm-gate-")));
  const standard = (domain, body) => {
    const file = path.join(ws, "std", domain, "STANDARD.md");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `---\ndomain: ${domain}\nsummary: ${domain} sum\n---\n\n${body}\n`);
    return file;
  };
  const files = {
    service: standard("service", "# Service\n\n- page + perPage\n\n---\n\nlast service rule"),
    react: standard("react", "# React\n\nlast react rule"),
    ui: standard("ui", "# UI\n\nlast ui rule"),
  };
  const domain = (name, glob) => ({
    applies_to: [glob],
    summary: `${name} sum`,
    path: files[name],
  });
  fs.mkdirSync(path.join(ws, ".werkmeister"));
  fs.writeFileSync(
    path.join(ws, ".werkmeister", "standards.json"),
    JSON.stringify({
      generated_by: "test",
      universal: [],
      domains: {
        service: domain("service", "**/api/**"),
        react: domain("react", "**/*.tsx"),
        ui: domain("ui", "**/*.tsx"),
      },
      strategy: "icm",
    }),
  );
  try {
    return fn(ws, files);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
}

test("icm gate: the first governed edit is denied with the whole standard, then the domain passes", () => {
  withIcmGate((ws, files) => {
    const api = path.join(ws, "repo", "api", "a.ts");
    assert.equal(
      decide(ws, "s1", api),
      [
        "Standards gate: this file is governed by these standards, given in full below: `service`. Apply them to this edit, then retry.",
        "",
        `--- service: ${files.service} (relative links start from its folder) ---`,
        "# Service\n\n- page + perPage\n\n---\n\nlast service rule",
        "",
        "---",
        "These rules win over conflicting task framing: if a rule and the task clash, apply the rule and say so in one line.",
        "This gate fires once; your retry will proceed.",
      ].join("\n"),
    );
    assert.equal(decide(ws, "s1", api), null, "the retry");
    assert.equal(decide(ws, "s1", path.join(ws, "repo", "api", "b.ts")), null, "same domain");
    assert.match(decide(ws, "s2", api), /^Standards gate:/, "another session");
  });
});

test("icm gate: a file two standards govern gets both in one deny", () => {
  withIcmGate((ws) => {
    const tsx = path.join(ws, "repo", "a.tsx");
    const reason = decide(ws, "s1", tsx);
    assert.match(reason, /given in full below: `react`, `ui`\. Apply/);
    assert.match(reason, /last react rule[\s\S]*last ui rule/);
    assert.equal(decide(ws, "s1", tsx), null);
    const later = decide(ws, "s1", path.join(ws, "repo", "api", "a.tsx"));
    assert.match(later, /last service rule/);
    assert.doesNotMatch(later, /react|`ui`/, "only what this session has not been given");
  });
});

/** Rewrites the fixture's manifest through *change*. */
function editManifest(ws, change) {
  const file = path.join(ws, ".werkmeister", "standards.json");
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  change(manifest);
  fs.writeFileSync(file, JSON.stringify(manifest));
}

test("icm gate: universal standards go along with the first deny, in load order, and never cause one", () => {
  withIcmGate((ws, files) => {
    editManifest(ws, (m) => {
      m.universal = ["ui", "react"];
      for (const name of m.universal) m.domains[name].applies_to = ["**/*"];
      delete m.domains.service;
    });
    const api = path.join(ws, "repo", "api", "a.ts");
    assert.equal(decide(ws, "s1", path.join(ws, "BRIEF.md")), null);
    assert.equal(decide(ws, "s1", api), null, "nothing but universal standards govern it");

    // A standard added to the manifest mid-session is denied once, with the base it had not sent yet.
    const service = { applies_to: ["**/api/**"], summary: "service sum", path: files.service };
    editManifest(ws, (m) => Object.assign(m.domains, { service }));
    const first = decide(ws, "s1", api);
    assert.match(first, /given in full below: `ui`, `react`, `service`\. Apply/);
    assert.match(first, /last ui rule[\s\S]*last react rule[\s\S]*last service rule/);
    assert.equal(decide(ws, "s1", api), null);

    const data = { applies_to: ["**/*.py"], summary: "", path: files.service };
    editManifest(ws, (m) => Object.assign(m.domains, { data }));
    const second = decide(ws, "s1", path.join(ws, "repo", "a.py"));
    assert.match(second, /given in full below: `data`\. Apply/, "the base is not sent twice");
  });
});

test("icm gate: a subagent and the main session are each denied once", () => {
  withIcmGate((ws) => {
    const api = path.join(ws, "repo", "api", "a.ts");
    for (const [session, agents] of [
      ["s1", ["a1", undefined, "a2"]],
      ["s2", [undefined, "a1"]],
    ])
      for (const agent of agents) {
        assert.match(decide(ws, session, api, agent), /last service rule/, `${session} ${agent}`);
        assert.equal(decide(ws, session, api, agent), null, `${session} ${agent}, the retry`);
      }
    for (const agent of ["../x", "a/b"]) assert.equal(decide(ws, "s3", api, agent), null);

    const input = { session_id: "s4", cwd: ws, tool_name: "Edit", tool_input: { file_path: api } };
    assert.match(runGate({ ...input, agent_id: "a1" }), /last service rule/);
    assert.match(runGate(input), /last service rule/, "main reads agent_id");
  });
});

test("jit gate: a subagent shares its session's state", () => {
  withGatedWorkspace(undefined, (ws) => {
    assert.match(decide(ws, "s1", src(ws), "a1"), /^Standards gate:/);
    assert.equal(decide(ws, "s1", src(ws)), null);
  });
});

test("a session that goes on after a strategy switch is denied afresh, both ways", () => {
  withIcmGate((ws) => {
    const api = path.join(ws, "repo", "api", "a.ts");
    // jit's deny only names a skill, so icm must still send the text.
    editManifest(ws, (m) => delete m.strategy);
    assert.match(decide(ws, "s1", api), /`w9r-implement`[\s\S]*`w9r-service-standard`/);
    editManifest(ws, (m) => Object.assign(m, { strategy: "icm" }));
    assert.match(decide(ws, "s1", api), /last service rule/);
    assert.equal(decide(ws, "s1", api), null);
    editManifest(ws, (m) => delete m.strategy);
    assert.match(decide(ws, "s1", api), /`w9r-implement`/);
  });
});

test("icm gate: an ungoverned edit passes, and no deny names a jit skill or a decision note", () => {
  withIcmGate((ws) => {
    assert.equal(decide(ws, "s1", src(ws)), null);
    const reason = decide(ws, "s1", path.join(ws, "repo", "api", "a.ts"));
    assert.doesNotMatch(reason, /w9r-|`decision`/);
  });
});

test("icm gate: a standard that can't be read is named with its summary, once", () => {
  withIcmGate((ws, files) => {
    fs.rmSync(files.service);
    const api = path.join(ws, "repo", "api", "a.ts");
    const reason = decide(ws, "s1", api);
    assert.ok(reason.includes(files.service));
    assert.match(reason, /Read this file before you retry\. Summary: service sum/);
    assert.equal(decide(ws, "s1", api), null);
  });
});

test("icm gate: a Codex apply_patch is denied with the standard's text", () => {
  withIcmGate((ws) => {
    const out = runGate({
      session_id: "s1",
      cwd: ws,
      hook_event_name: "PreToolUse",
      tool_name: "apply_patch",
      tool_input: { command: "*** Begin Patch\n*** Update File: repo/api/a.ts\n*** End Patch" },
    });
    const deny = JSON.parse(out).hookSpecificOutput;
    assert.equal(deny.permissionDecision, "deny");
    assert.match(deny.permissionDecisionReason, /last service rule/);
  });
});
