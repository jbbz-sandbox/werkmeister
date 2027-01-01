// SW-1465: the harness contract (docs/extend/adding-a-harness.md). Every layout and every
// adapter, the stub included, passes the same checks on synthetic data: no harness binary runs.
// A new harness adds its id to HARNESS_IDS and a seed below, and must pass every test here.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "harness-conformance-")));
// Session stores live under HOME, CODEX_HOME and GROK_HOME; point all into the temp root before dist loads.
process.env.HOME = path.join(root, "home");
process.env.CODEX_HOME = path.join(root, "codex");
process.env.GROK_HOME = path.join(root, "grok");
const bin = path.join(root, "bin");
for (const d of [process.env.HOME, process.env.CODEX_HOME, bin])
  fs.mkdirSync(d, { recursive: true });
// An OpenCode that knows no sessions until a seed writes list.json / export.json.
process.env.OPENCODE_BIN = path.join(bin, "opencode");
fs.writeFileSync(
  process.env.OPENCODE_BIN,
  `#!/bin/sh\ncase "$2" in list) cat "${bin}/list.json" 2>/dev/null || echo '[]' ;; export) cat "${bin}/export.json" ;; esac\n`,
);
fs.chmodSync(process.env.OPENCODE_BIN, 0o755);

const { HARNESS_IDS } = await import("../dist/harness/types.js");
const { harnessLayoutById } = await import("../dist/harness/layout.js");
const { claudeAdapter } = await import("../dist/harness/claude/index.js");
const { codexAdapter } = await import("../dist/harness/codex/adapter.js");
const { opencodeAdapter } = await import("../dist/harness/opencode/index.js");
const { cursorAdapter } = await import("../dist/harness/cursor/adapter.js");
const { stubAdapter } = await import("../dist/harness/stub/index.js");
const { BUILTIN_MODELS, modelTiers, resolveModel } = await import("../dist/model_tiers.js");
const { WorkspaceError } = await import("../dist/errors.js");

const ADAPTERS = {
  claude: claudeAdapter,
  codex: codexAdapter,
  opencode: opencodeAdapter,
  cursor: cursorAdapter,
  stub: stubAdapter,
};
const REQUIRED = [
  "id",
  "ask",
  "askJson",
  "askOrThrow",
  "askRepo",
  "sendTurn",
  "turnStatus",
  "transcript",
  "sessionSource",
  "sessionStartDir",
  "listSessions",
  "parseSession",
  "agentSignal",
  "usage",
  "resumeCommand",
  "reconcileCommand",
  "openIn",
];
const OPTIONAL = ["permissionMode"];
const IDLE = { state: "idle", startedAt: null, exitCode: null, error: null };

let n = 0;
const freshDir = () => {
  const d = path.join(root, `ws-${++n}`);
  fs.mkdirSync(d);
  return d;
};
/** The value, or the WorkspaceError an unsupported operation throws; anything else fails. */
async function supported(fn) {
  try {
    return await fn();
  } catch (e) {
    assert.ok(e instanceof WorkspaceError, `threw ${e}`);
    assert.match(e.message, /not supported/);
    return undefined;
  }
}

// One session per harness that reads a store, written where that harness files it.
const SEEDS = {
  claude(dir) {
    const proj = path.join(
      process.env.HOME,
      ".claude",
      "projects",
      dir.replace(/[^a-zA-Z0-9]/g, "-"),
    );
    fs.mkdirSync(proj, { recursive: true });
    const usage = { input_tokens: 10, output_tokens: 20 };
    fs.writeFileSync(
      path.join(proj, "s-claude.jsonl"),
      [
        {
          type: "user",
          timestamp: "2026-12-01T10:00:00Z",
          message: { role: "user", content: "hi" },
        },
        {
          type: "assistant",
          timestamp: "2026-12-01T10:00:05Z",
          message: {
            role: "assistant",
            model: "claude-opus-5-5",
            content: [{ type: "text", text: "ok" }],
            usage,
          },
        },
      ]
        .map((l) => JSON.stringify(l))
        .join("\n") + "\n",
    );
    return { sessionId: "s-claude", tokens: true };
  },
  codex(dir) {
    const day = path.join(process.env.CODEX_HOME, "sessions", "2026", "12", "01");
    fs.mkdirSync(day, { recursive: true });
    const line = (type, payload) =>
      JSON.stringify({ timestamp: "2026-12-01T10:00:00.000Z", type, payload });
    const msg = (role, text) =>
      line("response_item", {
        type: "message",
        role,
        content: [{ type: role === "user" ? "input_text" : "output_text", text }],
      });
    fs.writeFileSync(
      path.join(day, "rollout-2026-12-01T10-00-00-s-codex.jsonl"),
      [
        line("session_meta", { id: "s-codex", cwd: dir }),
        line("turn_context", { model: "gpt-6", cwd: dir }),
        msg("user", "hi"),
        msg("assistant", "ok"),
        line("event_msg", {
          type: "token_count",
          info: {
            total_token_usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 20 },
          },
        }),
      ].join("\n") + "\n",
    );
    return { sessionId: "s-codex", tokens: true };
  },
  opencode(dir) {
    // The shapes `session list --format json` and `session export` print on OpenCode 2.2.5.
    fs.writeFileSync(
      path.join(bin, "list.json"),
      JSON.stringify([
        { id: "s-opencode", title: "t", directory: dir, created: 1, updated: 1_800_000_000_000 },
      ]),
    );
    fs.writeFileSync(
      path.join(bin, "export.json"),
      JSON.stringify({
        info: { id: "s-opencode" },
        messages: [
          { type: "user", time: { created: 1_800_000_000_000 }, text: "hi" },
          {
            type: "assistant",
            time: { created: 1_800_000_001_000 },
            content: [{ type: "text", text: "ok" }],
          },
        ],
      }),
    );
    // shortcut in opencode/transcript.ts: no token totals for OpenCode sessions.
    return { sessionId: "s-opencode", tokens: false };
  },
  cursor(dir) {
    // The files Grok 2.0.25 writes.
    const store = path.join(process.env.GROK_HOME, "agent-host");
    const slug = dir.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "");
    const session = path.join(store, "sessions", "s-cursor");
    const transcript = path.join(store, "projects", slug, "agent-transcripts", "s-cursor");
    for (const d of [session, transcript]) fs.mkdirSync(d, { recursive: true });
    const line = (role, text) =>
      JSON.stringify({ role, message: { content: [{ type: "text", text }] } });
    fs.writeFileSync(
      path.join(transcript, "s-cursor.jsonl"),
      `${line("user", "<user_query>\nhi\n</user_query>")}\n${line("assistant", "ok")}\n`,
    );
    fs.writeFileSync(
      path.join(session, "meta.json"),
      JSON.stringify({ sessionId: "s-cursor", createdAtMs: 1, workspacePaths: [dir] }),
    );
    const usage = { inputTokens: 10, cachedReadTokens: 0, outputTokens: 20 };
    fs.writeFileSync(
      path.join(session, "usage.json"),
      JSON.stringify({ session: { turnCount: 1, modelUsage: { "grok-4.7": usage } }, turns: [] }),
    );
    return { sessionId: "s-cursor", tokens: true };
  },
};

test("every harness id has a layout and a model-tier entry, each named for its key", () => {
  for (const id of HARNESS_IDS) {
    assert.equal(harnessLayoutById(id).id, id);
    assert.ok(id in BUILTIN_MODELS, `BUILTIN_MODELS has no ${id}`);
  }
});

for (const id of HARNESS_IDS) {
  test(`layout ${id}: relative paths, a valid hooks case, a devcontainer flag`, () => {
    const l = harnessLayoutById(id);
    for (const p of [l.instructionsFile, l.skillsDir, l.importStub, l.settingsFile].filter(
      (x) => x !== undefined,
    )) {
      assert.ok(p && !path.isAbsolute(p) && !p.includes(".."), `${id}: ${p}`);
    }
    assert.equal(typeof l.devcontainer, "boolean");
    assert.equal(typeof l.agents, "boolean");
    assert.equal(typeof l.notice(), "string");
    const h = l.hooks;
    if (h.available === false) assert.ok(h.reason);
    else if (h.available === "own") {
      assert.ok(h.missing);
      const ws = freshDir();
      const file = h.write(ws);
      assert.ok(path.resolve(file).startsWith(`${ws}${path.sep}`), `${id} wrote ${file}`);
      assert.ok(fs.existsSync(file));
    } else assert.equal(h.available, true);
  });
}

for (const [label, a] of Object.entries(ADAPTERS)) {
  test(`adapter ${label}: exactly the interface's members`, () => {
    const keys = Object.keys(a);
    for (const k of REQUIRED) assert.ok(keys.includes(k), `${label} lacks ${k}`);
    for (const k of keys) assert.ok([...REQUIRED, ...OPTIONAL].includes(k), `${label} has ${k}`);
    assert.ok(HARNESS_IDS.includes(a.id));
  });

  test(`adapter ${label}: idle, empty and closed with nothing recorded`, async () => {
    const dir = freshDir();
    assert.deepEqual(a.turnStatus(`never-${label}`), IDLE);
    assert.deepEqual(a.parseSession(""), []);
    assert.equal(await a.openIn(dir), false);
    assert.equal(await a.sessionStartDir(dir, "nope"), null);
    assert.deepEqual((await supported(() => a.listSessions(dir))) ?? [], []);
    const t = await supported(() => a.transcript(dir));
    if (t) {
      assert.equal(t.sessionId, null);
      assert.deepEqual(t.messages, []);
      assert.equal(t.sessionCount, 0);
    }
    const u = await supported(() => a.usage("w", dir));
    if (u) {
      assert.deepEqual(u.totals, { input: 0, output: 0, cacheCreation: 0, cacheRead: 0 });
      assert.deepEqual(u.sessions, []);
    }
    if (a.permissionMode) assert.equal(await a.permissionMode(null), null);
  });

  // The prompt is free text; session ids come from the harness's own store (each adapter's tests pin those).
  test(`adapter ${label}: the resume prompt is one single-quoted argv`, async () => {
    const cmd = await supported(() => a.resumeCommand("s1", null, "it's $(id)"));
    if (cmd === undefined) return; // the stub opens no sessions
    assert.ok(cmd.endsWith(`'it'\\''s $(id)'`), cmd);
    assert.ok(!a.resumeCommand(null, null).includes("s1"));
  });
}

for (const a of [cursorAdapter, stubAdapter]) {
  test(`adapter ${a.id}: a question about a repo says it is not supported`, () =>
    assert.rejects(a.askRepo("/", "q", {}), { name: "WorkspaceError", message: /not supported/ }));
}

// SW-1539: an SDK imported anywhere else makes every install need it, whatever harness it uses.
test("only harness/<id>/ imports that harness's SDK", () => {
  const SDKS = {
    "@anthropic-ai/claude-agent-sdk": "claude",
    "@openai/codex-sdk": "codex",
    "@opencode-ai/sdk": "opencode",
  };
  const repo = path.join(import.meta.dirname, "..", "..", "..");
  const sources = fs
    .globSync("{packages/*/src,apps/*/src,plugins}/**/*.{ts,tsx,mts,js,mjs}", {
      cwd: repo,
      exclude: (f) => f === "node_modules" || f === "dist",
    })
    .filter((f) => !/__tests__|\.test\./.test(f));
  const imports = sources.flatMap((file) =>
    [
      ...fs
        .readFileSync(path.join(repo, file), "utf-8")
        .matchAll(/(?:from|import|import\(|require\()\s*["']([^"']+)["']/g),
    ]
      .map(([, spec]) => Object.keys(SDKS).find((s) => spec === s || spec.startsWith(`${s}/`)))
      .filter(Boolean)
      .map((sdk) => ({ file, sdk })),
  );
  assert.ok(imports.length, "found no SDK import at all, so the search is broken");
  for (const { file, sdk } of imports)
    assert.ok(
      file.startsWith(`packages/werkmeister-core/src/harness/${SDKS[sdk]}/`),
      `${file} imports ${sdk}`,
    );
});

test("resume options reach each harness's own flags", () => {
  const last = { last: true };
  assert.equal(claudeAdapter.resumeCommand(null, null, undefined, last), "claude --continue");
  assert.equal(
    claudeAdapter.resumeCommand("s1", null, "hi", { remoteControl: "ws" }),
    "claude --resume s1 --remote-control 'ws' 'hi'",
  );
  assert.match(codexAdapter.resumeCommand(null, null, undefined, last), / codex resume --last$/);
  assert.match(
    codexAdapter.resumeCommand("s1", null, undefined, { remoteControl: "ws" }),
    / codex resume 's1'$/,
  );
  assert.equal(opencodeAdapter.resumeCommand(null, null, undefined, last), "opencode --continue");
  assert.equal(
    opencodeAdapter.resumeCommand("s1", null, "hi", { remoteControl: "ws" }),
    "opencode --session 's1' --prompt 'hi'",
  );
  assert.equal(cursorAdapter.resumeCommand(null, null, undefined, last), "grok --continue");
  assert.equal(
    cursorAdapter.resumeCommand("s1", null, "hi", { remoteControl: "ws" }),
    "grok --resume 's1' 'hi'",
  );
});

for (const [label, seed] of Object.entries(SEEDS)) {
  test(`adapter ${label}: a seeded session reads back as a transcript, a session and usage`, async () => {
    const dir = freshDir();
    const a = ADAPTERS[label];
    const { sessionId, tokens } = seed(dir);
    const listed = await a.listSessions(dir);
    assert.deepEqual(
      listed.map((s) => [s.sessionId, s.isNewest]),
      [[sessionId, true]],
    );
    const t = await a.transcript(dir);
    assert.equal(t.sessionId, sessionId);
    assert.deepEqual(
      t.messages.map((m) => [m.role, m.text]),
      [
        ["user", "hi"],
        ["assistant", "ok"],
      ],
    );
    const u = await a.usage("w", dir);
    assert.deepEqual(
      u.sessions.map((s) => s.sessionId),
      [sessionId],
    );
    if (tokens) assert.equal(u.totals.output, 20);
  });
}

// childEnv puts ~/.local/bin first on PATH, so fakes there stand in for the real ps and lsof.
test("openIn sees each harness's interactive process in the workspace, never its headless one", async () => {
  const dir = freshDir();
  const fakes = path.join(process.env.HOME, ".local", "bin");
  fs.mkdirSync(fakes, { recursive: true });
  const fake = (name, body) => {
    fs.writeFileSync(path.join(fakes, name), `#!/bin/sh\n${body}\n`);
    fs.chmodSync(path.join(fakes, name), 0o755);
  };
  // Every listed pid sits in the workspace; openIn decides only by which pids it asks lsof about.
  fake("lsof", `echo "$6" | tr ',' '\\n' | while read p; do echo "p$p"; echo "n${dir}"; done`);
  const rows = {
    claude: [
      ["/usr/bin/claude --resume s1", true],
      ["claude -p hi", false],
      ["claude --print x", false],
    ],
    codex: [
      ["codex resume --last", true],
      ["codex exec hi", false],
      ["codex e hi", false],
    ],
    opencode: [
      ["/opt/oc/opencode --continue", true],
      ["opencode run hi", false],
    ],
    cursor: [
      ["grok --resume s1", true],
      ["grok -p hi", false],
      ["grok agent stdio", false],
      ["grok --single=x", false],
    ],
  };
  try {
    for (const [label, cases] of Object.entries(rows))
      for (const [args, open] of cases) {
        fake("ps", `echo "4242 ${args}"`);
        assert.equal(await ADAPTERS[label].openIn(dir), open, `${label}: ${args}`);
      }
    fake("ps", `echo "4242 claude --resume s1"`);
    assert.equal(await opencodeAdapter.openIn(dir), false, "another harness's process");
    assert.equal(await claudeAdapter.openIn(freshDir()), false, "a process outside the workspace");
  } finally {
    fs.rmSync(fakes, { recursive: true, force: true });
  }
});

test("a harness whose model-tier entry is null takes no model", () => {
  const takesNone = HARNESS_IDS.filter((id) => BUILTIN_MODELS[id] === null);
  assert.deepEqual(takesNone, ["mcp", "cursor"]);
  for (const id of takesNone) {
    assert.deepEqual(resolveModel(null, id, {}), { model: null, tier: null });
    assert.ok(!(id in modelTiers({}).byHarness));
  }
});
