// SW-1538: the Grok session reader, on synthetic files in the layout Grok 2.0.25 writes under
// ~/.grok/agent-host (the shapes were read from real sessions, keys and types only).

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cursor-sessions-")));
process.env.HOME = path.join(root, "home");
process.env.GROK_HOME = path.join(root, "grok");
fs.mkdirSync(process.env.HOME, { recursive: true });
const { cursorAdapter } = await import("../dist/harness/cursor/adapter.js");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const store = path.join(process.env.GROK_HOME, "agent-host");
const text = (t) => ({ type: "text", text: t });
const tool = (name, input) => ({ type: "tool_use", id: "t1", name, input });
const line = (role, ...content) => JSON.stringify({ role, message: { content } });
const typed = (t) =>
  line(
    "user",
    text(
      `<timestamp>Friday, Dec 27, 2026, 9:00 AM (UTC-8)</timestamp>\n<user_query>\n${t}\n</user_query>`,
    ),
  );

/** Writes session *id*, started in *cwd* and last changed at *minute*. */
function seed(cwd, id, minute, lines, usage) {
  const slug = cwd.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "");
  const file = path.join(store, "projects", slug, "agent-transcripts", id, `${id}.jsonl`);
  const session = path.join(store, "sessions", id);
  for (const d of [path.dirname(file), session]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(file, lines.map((l) => `${l}\n`).join(""));
  fs.writeFileSync(
    path.join(session, "meta.json"),
    JSON.stringify({ sessionId: id, createdAtMs: Date.UTC(2026, 11, 27), workspacePaths: [cwd] }),
  );
  if (usage) fs.writeFileSync(path.join(session, "usage.json"), JSON.stringify(usage));
  const at = new Date(Date.UTC(2026, 11, 27, 9, minute));
  fs.utimesSync(file, at, at);
  return file;
}
let n = 0;
const freshDir = () => {
  const d = path.join(root, `ws-${++n}`);
  fs.mkdirSync(d);
  return d;
};

test("a transcript drops Grok's wrapper tags and shows one row per tool call", async () => {
  const dir = freshDir();
  seed(dir, "s1", 0, [
    typed("fix the <b> tag"),
    line("assistant", text("Looking."), tool("Shell", { command: "npm test\nls" })),
    line("assistant", tool("Read", { path: "/a.ts" }), tool("Glob", { glob_pattern: "*.ts" })),
    line("user", text("<timestamp>x</timestamp>\nno query tag")),
    line("assistant", tool("Todo", {})),
    '{"role":"assistant","message":{"content":[{"type":"te',
  ]);
  const { messages } = await cursorAdapter.transcript(dir);
  assert.deepEqual(
    messages.map((m) => `${m.role}: ${m.text}`),
    [
      "user: fix the <b> tag",
      "assistant: Looking.",
      "tool: Shell: npm test",
      "tool: Read: /a.ts",
      "tool: Glob: *.ts",
      "user: no query tag",
      "tool: Todo",
    ],
  );
});

test("sessions below the workspace count, a neighbour folder's don't, newest first", async () => {
  const dir = freshDir();
  seed(dir, "old", 1, [typed("one")]);
  seed(path.join(dir, "code", "app"), "below", 2, [typed("two")]);
  seed(`${dir}-other`, "neighbour", 3, [typed("three")]);
  const listed = await cursorAdapter.listSessions(dir);
  assert.deepEqual(
    listed.map((s) => [s.sessionId, s.title, s.isNewest]),
    [
      ["below", "two", true],
      ["old", "one", false],
    ],
  );
  assert.equal((await cursorAdapter.transcript(dir, 20, "old")).sessionId, "old");
  assert.equal(await cursorAdapter.sessionStartDir(dir, "below"), path.join(dir, "code", "app"));
  assert.equal(await cursorAdapter.sessionStartDir(dir, "neighbour"), null);
});

// A turn Grok refuses (usage limit) leaves an empty transcript and no usage.json.
test("an empty session never hides the last real one, but the live tailer moves to it", async () => {
  const dir = freshDir();
  seed(dir, "real", 1, [typed("hi")]);
  const file = seed(dir, "refused", 2, []);
  assert.equal((await cursorAdapter.transcript(dir)).sessionId, "real");
  assert.deepEqual(
    (await cursorAdapter.listSessions(dir)).map((s) => s.sessionId),
    ["real"],
  );
  const src = await cursorAdapter.sessionSource(dir);
  assert.equal(src.sessionFile, file);
  assert.equal(src.projectDir, path.dirname(path.dirname(file)));
});

test("a half-written or foreign session folder is skipped", async () => {
  const dir = freshDir();
  seed(dir, "good", 1, [typed("hi")]);
  const bad = path.join(store, "sessions", "bad");
  fs.mkdirSync(bad, { recursive: true });
  fs.writeFileSync(path.join(bad, "meta.json"), "{");
  fs.mkdirSync(path.join(store, "sessions", "no-meta"), { recursive: true });
  assert.equal((await cursorAdapter.listSessions(dir)).length, 1);
});

// The turn SW-1533 recorded: Grok itself reported $0.05227 for these tokens.
test("usage takes the cached tokens out of the input and prices grok-4.7", async () => {
  const dir = freshDir();
  const tokens = {
    inputTokens: 11178 + 50816,
    cachedReadTokens: 50816,
    cacheCreationTokens: 0,
    outputTokens: 751,
  };
  seed(dir, "u1", 1, [typed("hi")], {
    session: { ...tokens, turnCount: 1, modelUsage: { "grok-4.7": tokens } },
    turns: [{ turnNumber: 1, endedAt: "2026-12-27T10:00:00.123456-08:00" }],
  });
  const u = await cursorAdapter.usage("w", dir);
  assert.deepEqual(u.totals, { input: 11178, output: 751, cacheCreation: 0, cacheRead: 50816 });
  assert.equal(u.estUsd.toFixed(5), "0.05227");
  assert.equal(u.activeMinutes, null);
  assert.equal(u.sessions[0].firstTurn, "2026-12-27T00:00:00.000Z");
  assert.equal(u.sessions[0].lastTurn, "2026-12-27T18:00:00.123Z");
});
