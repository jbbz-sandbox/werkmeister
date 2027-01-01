// SW-318: close-out's context.json / context.md: peak and % of the window, compactions, the
// first-turn baseline with /context's category breakdown, tool-result tokens and stage-end sizes.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import {
  buildContextSnapshot,
  parseContextReport,
  reduceSessionContext,
  renderContextMd,
  writeContextSnapshot,
} from "../dist/context_snapshot.js";

// stage.done events are read from a log of this file's own, never ~/.werkmeister.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "context-home-"));
process.env.WERKMEISTER_CONFIG_FILE = path.join(tmp, "config.yaml");
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// The layout `claude -p /context --output-format json` prints in .result (Claude Code 2.1.330).
const REPORT = `## Context Usage

**Model:** claude-opus-5-5
**Tokens:** 26.8k / 400k (7%)

### Estimated usage by category

| Category | Tokens | Percentage |
|----------|--------|------------|
| System prompt | 2.8k | 0.7% |
| System tools | 915 | 0.2% |
| MCP tools | 1.2k | 0.3% |
| Memory files | 5.1k | 1.3% |
| Skills | 10k | 2.5% |
| Messages | 3.2k | 0.8% |
| Free space | 340.2k | 85.1% |
| Autocompact buffer | 33k | 8.3% |

### MCP Tools

| Tool | Server | Tokens |
|------|--------|--------|
| mcp__jira__getIssue | jira | 1.5k |
| mcp__jira__search | jira | 500 |
| mcp__docs__read | docs | 800 |

### Custom Agents

| Agent Type | Source | Tokens |
|------------|--------|--------|
| reviewer | Plugin | 87 |

### Memory Files

| Type | Path | Tokens |
|------|------|--------|
| Project | /ws/CLAUDE.md | 1.7k |
| AutoMem | /home/memory/MEMORY.md | 929 |

### Skills

| Skill | Source | Tokens |
|-------|--------|--------|
| triage | User | ~100 |
`;

test("one response on several lines is one turn, with every line's tool call; lines with no id each count (SW-1753)", () => {
  const line = (id, tool) =>
    JSON.stringify({
      type: "assistant",
      timestamp: "2026-11-01T10:00:00.000Z",
      message: {
        id,
        model: "claude-opus-5-5",
        usage: { input_tokens: 10 },
        content: [{ type: "tool_use", id: `use-${tool}`, name: tool, input: {} }],
      },
    });
  const result = (tool) =>
    JSON.stringify({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: `use-${tool}`, content: "ok" }] },
    });
  const s = reduceSessionContext(
    [
      line("msg_1", "Read"),
      line("msg_1", "Grep"),
      result("Read"),
      result("Grep"),
      line(undefined, "Bash"),
      line(undefined, "Edit"),
    ].join("\n"),
    "s1",
    [],
  );
  assert.equal(s.turns, 3);
  assert.deepEqual(s.toolResults.map((t) => t.tool).sort(), ["Grep", "Read"]);
});

test("parseContextReport reads the window, categories, MCP servers and tools, memory files", () => {
  const b = parseContextReport(REPORT);
  assert.equal(b.model, "claude-opus-5-5");
  assert.equal(b.window, 400_000);
  assert.deepEqual(b.categories.slice(0, 3), [
    { name: "System prompt", tokens: 2800 },
    { name: "System tools", tokens: 915 },
    { name: "MCP tools", tokens: 1200 },
  ]);
  assert.equal(b.categories.at(-1).name, "Autocompact buffer");
  assert.deepEqual(b.mcpServers, [
    { server: "jira", tokens: 2000 },
    { server: "docs", tokens: 800 },
  ]);
  assert.deepEqual(b.mcpTools[0], { tool: "mcp__jira__getIssue", server: "jira", tokens: 1500 });
  assert.deepEqual(b.memoryFiles, [
    { type: "Project", path: "/ws/CLAUDE.md", tokens: 1700 },
    { type: "AutoMem", path: "/home/memory/MEMORY.md", tokens: 929 },
  ]);
  assert.deepEqual(b.agents, [{ name: "reviewer", tokens: 87 }]);
  assert.deepEqual(b.skills, [{ name: "triage", tokens: 100 }]);
});

const MODEL = "claude-opus-5-5";
const assistant = (at, context, toolUses = []) => ({
  type: "assistant",
  timestamp: at,
  message: {
    model: MODEL,
    usage: { input_tokens: 10, cache_read_input_tokens: context - 10, output_tokens: 99 },
    content: toolUses.map(([id, name, input]) => ({ type: "tool_use", id, name, input })),
  },
});
const results = (at, ...parts) => ({
  type: "user",
  timestamp: at,
  message: {
    content: parts.map(([id, content]) => ({ type: "tool_result", tool_use_id: id, content })),
  },
});
const LINES = [
  { type: "user", timestamp: "2026-11-01T10:00:00.000Z", message: { content: "go" } },
  assistant("2026-11-01T10:01:00.000Z", 10_000, [
    ["t1", "Read", { file_path: "/ws/BRIEF.md" }],
    ["t2", "Bash", { command: "git status" }],
  ]),
  results("2026-11-01T10:01:30.000Z", ["t1", "x".repeat(4000)], ["t2", "y".repeat(800)]),
  "not json",
  assistant("2026-11-01T10:02:00.000Z", 60_000, [
    ["t3", "Read", { file_path: "/ws/src/a.ts" }],
    ["t4", "mcp__jira__getIssue", { key: "SW-1" }],
  ]),
  results(
    "2026-11-01T10:02:30.000Z",
    ["t3", "z".repeat(400)],
    [
      "t4",
      [
        { type: "text", text: "w".repeat(2000) },
        { type: "image", source: {} },
      ],
    ],
  ),
  assistant("2026-11-01T10:20:00.000Z", 300_000),
  {
    type: "system",
    subtype: "compact_boundary",
    timestamp: "2026-11-01T10:21:00.000Z",
    compactMetadata: { trigger: "auto", preTokens: 300_000, postTokens: 20_000 },
  },
  assistant("2026-11-01T10:30:00.000Z", 25_000),
];
const TEXT = LINES.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n");
const STAGES = [
  { stage: "01_research", finishedAt: "2026-11-01T10:10:00.000Z", minutes: 10 },
  { stage: "02_spec", finishedAt: "2026-11-01T10:25:00.000Z", minutes: 15 },
  { stage: "03_implement", finishedAt: null, minutes: null },
];

test("reduceSessionContext: peak, baseline, compaction, per-tool results, stage ends", () => {
  const s = reduceSessionContext(TEXT, "s1", STAGES);
  assert.equal(s.model, MODEL);
  assert.equal(s.turns, 4);
  assert.deepEqual(s.peak, { tokens: 300_000, pct: null, turn: 3, at: "2026-11-01T10:20:00.000Z" });
  assert.deepEqual(s.baseline, { tokens: 10_000, at: "2026-11-01T10:01:00.000Z" });
  assert.deepEqual(s.compactions, [
    {
      turn: 3,
      at: "2026-11-01T10:21:00.000Z",
      stage: "02_spec",
      trigger: "auto",
      before: 300_000,
      after: 20_000,
    },
  ]);
  assert.deepEqual(s.toolResults, [
    { tool: "Read", count: 2, estTokens: 1100 },
    { tool: "mcp__jira__getIssue", count: 1, estTokens: 500 },
    { tool: "Bash", count: 1, estTokens: 200 },
  ]);
  assert.deepEqual(
    s.largestResults.map((r) => [r.tool, r.target, r.estTokens]),
    [
      ["Read", "/ws/BRIEF.md", 1000],
      ["mcp__jira__getIssue", null, 500],
      ["Bash", "git status", 200],
      ["Read", "/ws/src/a.ts", 100],
    ],
  );
  assert.deepEqual(s.stageEnds, [
    { stage: "01_research", tokens: 60_000, at: "2026-11-01T10:10:00.000Z" },
    { stage: "02_spec", tokens: 300_000, at: "2026-11-01T10:25:00.000Z" },
  ]);
  assert.equal(reduceSessionContext(JSON.stringify(LINES[0]), "empty", STAGES), null);
});

// SW-1747: the records Claude Code 2.1.358 writes before the first turn. Every text the report must
// not print holds SECRET.
const reminder = (body) => `<system-reminder>\n${body}\n</system-reminder>\n`;
const SHAPE = {
  type: "api-request-shape",
  shapeHash: "shape1",
  shape: {
    system: [
      { type: "text", text: "You are Claude Code. SECRET" },
      {
        type: "text",
        text: `# Session\nSECRET\n# Memory tools\n\n<user_memory>\n# Memory\n${"SECRET".repeat(100)}\n</user_memory>\n\n## Privacy\nSECRET\n# Environment\nSECRET`,
      },
    ],
    tools: [
      { name: "Bash", description: "SECRET".repeat(50), input_schema: { type: "object" } },
      { name: "mcp__jira__search", description: "SECRET".repeat(20), input_schema: {} },
      { name: "mcp__memory__memory_read", description: "SECRET".repeat(10), input_schema: {} },
      { name: "Later", description: "SECRET".repeat(999), input_schema: {}, defer_loading: true },
    ],
  },
};
const blob = (hash, role, ...texts) => ({
  type: "api-request-blob",
  hash,
  message: { role, content: texts.map((text) => ({ type: "text", text })) },
});
const PLACEHOLDER =
  "[Request-replay record: an account-memory snapshot was sent here. It is never saved, so it is not in this record.]";
const USER_TEXTS = [
  reminder("## Auto mode rules\nSECRET"),
  reminder(
    `Codebase and user instructions are shown below.\n\nContents of /ws/CLAUDE.md (project instructions, checked into the codebase):\n\n${"SECRET".repeat(30)}\nContents of the plan SECRET (draft):\n\nContents of /ws/a|b/AGENTS.md (project instructions, checked into the codebase):\n\nSECRET`,
  ),
  reminder("Auto-memory is shown below.\n- SECRET.md: SECRET"),
  "Start the run. SECRET\nToday's date is SECRET",
];
const USER_BLOB = blob("user1", "user", ...USER_TEXTS);
const SYSTEM_BLOB = blob(
  "system1",
  "system",
  `SessionStart hook additional context: SECRET
# Environment
You have been invoked in the following environment:
 - SECRET

The following deferred tools are now available via ToolSearch. SECRET
CronCreate

Available agent types for the Agent tool:
- Explore: SECRET
- plugin-dev:reviewer: SECRET

# MCP Server Instructions

## SECRET
SECRET

The following skills are available for use with the Skill tool:

- triage: SECRET ${"x".repeat(900)}
  more of triage: SECRET
- plugin-dev:hooks: SECRET
- ship-local (ship): SECRET
- bare

Today's date is 2026-12-31.`,
);
const REQUEST = {
  type: "api-request",
  shapeHash: "shape1",
  keep: 0,
  tail: ["user1", "system1"],
};
const transcript = (...records) => [...records, ...LINES].map((l) => JSON.stringify(l)).join("\n");
const FULL = transcript(SHAPE, USER_BLOB, SYSTEM_BLOB, REQUEST);
const startingOf = (text) => reduceSessionContext(text, "s1", STAGES).startingContext;
const partOf = (ctx, group, part) =>
  ctx.groups.find((g) => g.name === group)?.parts.find((p) => p.name === part);
const namesOf = (part) => part?.items.map((i) => i.name).sort();
const total = (rows) => rows.reduce((n, r) => n + r.estTokens, 0);
const reportOf = (text) =>
  renderContextMd({
    schema: 1,
    workspace: "demo",
    ticket: null,
    outcome: "open",
    closedAt: "",
    summary: {
      sessions: 1,
      maxPeakPct: null,
      maxPeakTokens: 0,
      compactions: 0,
      contextStrategy: null,
    },
    baselines: {},
    sessions: [reduceSessionContext(text, "s1", STAGES)],
  });

test("starting context: a full transcript splits into groups, parts and items that add up to the total", () => {
  const ctx = startingOf(FULL);
  assert.equal(ctx.method, "characters / 3");
  assert.deepEqual(
    ctx.groups.map((g) => [g.name, g.parts.map((p) => p.name).sort()]),
    [
      ["Memory", ["instructions", "project memory list", "tools"]],
      ["Other tools", ["built-in", "jira", "names of deferred tools"]],
      [
        "Skills and plugins",
        ["MCP server instructions", "SessionStart hook text", "agent list", "skill list"],
      ],
      ["Claude Code", ["reminders", "system prompt"]],
      ["Project", ["instruction files", "starting prompt"]],
    ],
  );
  assert.deepEqual(namesOf(partOf(ctx, "Other tools", "built-in")), ["Bash"]);
  assert.deepEqual(namesOf(partOf(ctx, "Other tools", "jira")), ["mcp__jira__search"]);
  assert.deepEqual(namesOf(partOf(ctx, "Memory", "tools")), ["mcp__memory__memory_read"]);
  assert.deepEqual(namesOf(partOf(ctx, "Skills and plugins", "agent list")), [
    "(heading)",
    "Explore",
    "plugin-dev:reviewer",
  ]);
  assert.deepEqual(namesOf(partOf(ctx, "Skills and plugins", "skill list")), [
    "(heading)",
    "bare",
    "plugin-dev:hooks",
    "ship-local (ship)",
    "triage",
  ]);
  assert.deepEqual(namesOf(partOf(ctx, "Project", "instruction files")), [
    "/ws/CLAUDE.md",
    "/ws/a|b/AGENTS.md",
  ]);
  // "Bash" + 300 characters + {"type":"object"} = 321 characters.
  assert.equal(partOf(ctx, "Other tools", "built-in").estTokens, 107);
  // From "# Memory tools" up to "# Environment", the section after </user_memory> included.
  assert.equal(partOf(ctx, "Memory", "instructions").estTokens, Math.round(674 / 3));
  for (const g of ctx.groups) {
    assert.equal(total(g.parts), g.estTokens);
    for (const p of g.parts) assert.equal(total(p.items), p.estTokens);
  }
  assert.equal(total(ctx.groups) + ctx.notRecorded, 10_000);
  assert.equal(ctx.accountMemoryOmitted, false);
});

test("starting context: the text report shows the groups, not recorded and the largest items", () => {
  const md = reportOf(FULL);
  assert.match(
    md,
    /^First turn: 10,000 tokens \(measured\)\. The parts are estimates: characters \/ 3\.$/m,
  );
  assert.match(md, /^\| \*\*Other tools\*\* \| [\d,]+ \|$/m);
  assert.match(md, /^\| Other tools: built-in \| 107 \|$/m);
  assert.match(md, /^\| \*\*Not recorded\*\* \| [\d,]+ \|$/m);
  assert.match(md, /^\| \*\*Total \(measured\)\*\* \| 10,000 \|$/m);
  assert.match(md, /^Not recorded is the total minus the estimates: the estimate error\.$/m);
  const largest = md.split("### Largest starting items")[1].split("###")[0];
  const rows = largest.split("\n").filter((l) => /^\| .* \d+ \|$/.test(l));
  assert.equal(rows.length, 10);
  assert.match(rows[0], /^\| triage \| Skills and plugins: skill list \| \d+ \|$/);
  assert.match(largest, /^\| \/ws\/CLAUDE\.md \| Project: instruction files \| \d+ \|$/m);
});

test("starting context: the same transcript gives the same report, and no text of a prompt, memory or instruction file", () => {
  const json = () => JSON.stringify(reduceSessionContext(FULL, "s1", STAGES));
  assert.equal(json(), json());
  assert.equal(reportOf(FULL), reportOf(FULL));
  assert.match(json(), /plugin-dev:hooks/);
  assert.match(reportOf(FULL), /triage/);
  assert.doesNotMatch(json(), /SECRET/);
  assert.doesNotMatch(reportOf(FULL), /SECRET/);
});

test("starting context: breakdown unavailable without the records or with malformed ones; the rest still renders", () => {
  const cases = {
    "no records": TEXT,
    "a record type that is no string": transcript({ type: 5 }),
    "no messages": transcript(SHAPE),
    "no shape": transcript(USER_BLOB, SYSTEM_BLOB),
    "tools is not a list": transcript({ ...SHAPE, shape: { system: [], tools: {} } }, USER_BLOB),
    "a tool with no name": transcript({ ...SHAPE, shape: { system: [], tools: [{}] } }, USER_BLOB),
    "a tool name that is no string": transcript(
      { ...SHAPE, shape: { system: [], tools: [{ name: 5 }] } },
      USER_BLOB,
    ),
    "a request with no tail": transcript(SHAPE, USER_BLOB, { ...REQUEST, tail: undefined }),
    "a shape the request names is missing": transcript(SHAPE, USER_BLOB, SYSTEM_BLOB, {
      ...REQUEST,
      shapeHash: "other",
    }),
    "a request whose tail is no list": transcript(SHAPE, USER_BLOB, { ...REQUEST, tail: "user1" }),
    "a message with no content": transcript(SHAPE, { ...USER_BLOB, message: { role: "user" } }),
    "a text part with no text": transcript(SHAPE, {
      ...USER_BLOB,
      message: { role: "user", content: [{ type: "text" }] },
    }),
    "a message the request names is missing": transcript(SHAPE, USER_BLOB, REQUEST),
    "a request on top of an earlier one": transcript(SHAPE, USER_BLOB, SYSTEM_BLOB, {
      ...REQUEST,
      keep: 2,
    }),
  };
  for (const [name, text] of Object.entries(cases)) {
    assert.equal(startingOf(text), null, name);
    const md = reportOf(text);
    assert.match(
      md,
      /^First turn: 10,000 tokens \(measured\); breakdown unavailable\.$/m,
      `${name}: total`,
    );
    assert.match(md, /^\| Read \| 2 \| 1,100 \|$/m, `${name}: rest`);
  }
});

test("starting context: a memory placeholder is not counted and is named under not recorded", () => {
  const withMemory = blob("user1", "user", PLACEHOLDER, ...USER_TEXTS);
  const text = transcript(SHAPE, withMemory, SYSTEM_BLOB, REQUEST);
  const ctx = startingOf(text);
  assert.equal(ctx.accountMemoryOmitted, true);
  assert.deepEqual(ctx.groups, startingOf(FULL).groups);
  assert.match(
    reportOf(text),
    /^Not recorded is the total minus the estimates: account memory text, which the transcript leaves out, and the estimate error\.$/m,
  );
});

test("starting context: only the first request's records count", () => {
  const stale = blob("stale", "user", "y".repeat(5000));
  const later = blob("later", "user", "z".repeat(5000));
  const text = [
    FULL.replace(JSON.stringify(REQUEST), `${JSON.stringify(stale)}\n${JSON.stringify(REQUEST)}`),
    JSON.stringify(later),
    JSON.stringify({ ...REQUEST, keep: 2, tail: ["later"] }),
  ].join("\n");
  assert.ok(startingOf(text));
  assert.deepEqual(startingOf(text), startingOf(FULL));
  // The ticket names only the shape and the messages: without the request line, all of them count.
  assert.deepEqual(startingOf(transcript(SHAPE, USER_BLOB, SYSTEM_BLOB)), startingOf(FULL));
});

test("starting context: a session that starts with a failed call is measured on its first real turn", () => {
  const failed = {
    type: "assistant",
    timestamp: "2026-11-01T09:59:00.000Z",
    message: { model: "<synthetic>", usage: { input_tokens: 0 }, content: [] },
  };
  const s = reduceSessionContext(
    transcript(failed, SHAPE, USER_BLOB, SYSTEM_BLOB, REQUEST),
    "s1",
    STAGES,
  );
  assert.deepEqual(s.baseline, { tokens: 10_000, at: "2026-11-01T10:01:00.000Z" });
  assert.deepEqual(s.startingContext, startingOf(FULL));

  const request = [SHAPE, USER_BLOB, SYSTEM_BLOB, REQUEST];
  // The next request builds on the failed one's messages.
  assert.equal(startingOf(transcript(...request, failed, { ...REQUEST, keep: 2 })), null);
  const onlyFailed = [...request, failed].map((l) => JSON.stringify(l)).join("\n");
  assert.equal(startingOf(onlyFailed), null);
  assert.match(
    reportOf(onlyFailed),
    /^First turn: 0 tokens \(measured\); breakdown unavailable\.$/m,
  );
});

test("starting context: each known opening line ends the list before it", () => {
  const skills = "The following skills are available for use with the Skill tool:\n- triage: x\n";
  for (const opening of [
    "SessionStart hook additional context:",
    "You have been invoked in the following environment:",
    "The following deferred tools are now available",
    "The following MCP servers are still connecting",
    "Available agent types for the Agent tool:",
    "When you launch multiple agents for independent work,",
    "# MCP Server Instructions",
    "The skills below are served by MCP servers.",
    "End of the skills that MCP servers serve.",
    "This list is shortened to save room:",
    "While auto mode is active:",
    "Today's date is ",
  ]) {
    const ctx = startingOf(transcript(SHAPE, blob("m", "system", `${skills}${opening} more text`)));
    const triage = partOf(ctx, "Skills and plugins", "skill list").items.find(
      (i) => i.name === "triage",
    );
    assert.equal(triage.estTokens, Math.round("- triage: x\n".length / 3), opening);
  }
  const end = blob("m", "user", reminder(`The list ends here. ${"x".repeat(299)}`));
  assert.ok(partOf(startingOf(transcript(SHAPE, end)), "Memory", "project memory list"));
});

test("starting context: memory rules that end the system prompt count to its end", () => {
  const system = [{ type: "text", text: "<user_memory>\nx\n</user_memory>\nrules" }];
  const ctx = startingOf(transcript({ ...SHAPE, shape: { system, tools: [] } }, USER_BLOB));
  assert.equal(partOf(ctx, "Memory", "instructions").estTokens, Math.round(36 / 3));
});

test("starting context: a section heading inside an instruction file doesn't hide the files after it", () => {
  const files = blob(
    "user1",
    "user",
    reminder(
      "Codebase and user instructions are shown below.\n\nContents of /ws/app (old)/CLAUDE.md (project instructions, checked into the codebase):\n\n# MCP Server Instructions\nToday's date is unknown\nContents of /srv/app are SECRET, see Bob (old):\n\nContents of /ws/AGENTS.md (project instructions):\n\nx\nContents of ~/.claude/CLAUDE.md (user's private global instructions for all projects):\n\nx\nContents of C:\\ws\\CLAUDE.md (project instructions):\n\nx",
    ),
  );
  const ctx = startingOf(transcript(SHAPE, files));
  assert.deepEqual(namesOf(partOf(ctx, "Project", "instruction files")), [
    "/ws/AGENTS.md",
    "/ws/app (old)/CLAUDE.md",
    "C:\\ws\\CLAUDE.md",
    "~/.claude/CLAUDE.md",
  ]);
  assert.equal(partOf(ctx, "Skills and plugins", "MCP server instructions"), undefined);
});

test("starting context: text under no known heading counts as other text", () => {
  const plain = { type: "api-request-blob", hash: "p", message: { role: "system" } };
  plain.message.content = `New section\n${"n".repeat(288)}`;
  const ctx = startingOf(transcript(SHAPE, plain));
  assert.equal(partOf(ctx, "Other", "other text").estTokens, 100);
});

test("starting context: a list's closing text is not charged to its last item", () => {
  const list = (end) =>
    startingOf(
      transcript(
        SHAPE,
        blob(
          "m",
          "system",
          `Available agent types for the Agent tool:\n- Explore: x\n${end ? "When you launch multiple agents for independent work, y\n" : ""}The following skills are available for use with the Skill tool:\n- triage: x\n${end ? "The skills below are served by MCP servers. y\n- srv:one: x\nEnd of the skills that MCP servers serve. y\nThis list is shortened to save room: y\nWhile auto mode is active:\ny\nThe following MCP servers are still connecting y\n" : ""}`,
        ),
      ),
    );
  const sizeOf = (ctx, part, name) =>
    partOf(ctx, "Skills and plugins", part).items.find((i) => i.name === name).estTokens;
  for (const [part, name] of [
    ["agent list", "Explore"],
    ["skill list", "triage"],
  ])
    assert.equal(sizeOf(list(true), part, name), sizeOf(list(false), part, name), name);
  assert.equal(sizeOf(list(true), "skill list", "srv:one"), Math.round(13 / 3));
});

test("starting context: estimates over the total give a negative not recorded", () => {
  const big = blob("user1", "user", "p".repeat(60_000));
  const text = transcript(SHAPE, big, SYSTEM_BLOB, REQUEST);
  const ctx = startingOf(text);
  assert.ok(ctx.notRecorded < 0);
  assert.equal(total(ctx.groups) + ctx.notRecorded, 10_000);
  assert.match(reportOf(text), /the estimate error\. The estimates exceed the total\.$/m);
});

test("starting context: close-out writes it to context.md and context.json", async () => {
  const ws = stagedWorkspace();
  await withSession(
    ws,
    "exit 1",
    async () => {
      await writeContextSnapshot(ws, "demo", {}, "shipped");
      const md = fs.readFileSync(path.join(ws, "context.md"), "utf8");
      assert.match(md, /^### Starting context$/m);
      assert.match(md, /^\| \*\*Not recorded\*\* \| [\d,]+ \|$/m);
      const s = JSON.parse(fs.readFileSync(path.join(ws, "context.json"), "utf8"));
      assert.deepEqual(s.sessions[0].startingContext, startingOf(FULL));
    },
    FULL,
  );
});

/** A temp HOME whose Claude project dir for *ws* holds *text*, and a fake `claude` on CLAUDE_BIN. */
async function withSession(ws, claudeScript, fn, text = TEXT) {
  const home = fs.mkdtempSync(path.join(tmp, "home-"));
  const dir = path.join(home, ".claude", "projects", ws.replace(/[^a-zA-Z0-9]/g, "-"));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "s1.jsonl"), text);
  const bin = path.join(home, "claude");
  fs.writeFileSync(bin, `#!/bin/sh\n${claudeScript}\n`, { mode: 0o755 });
  const prev = { HOME: process.env.HOME, CLAUDE_BIN: process.env.CLAUDE_BIN };
  Object.assign(process.env, { HOME: home, CLAUDE_BIN: bin });
  try {
    return await fn(home);
  } finally {
    for (const [k, v] of Object.entries(prev))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  }
}

function stagedWorkspace() {
  const ws = fs.mkdtempSync(path.join(tmp, "ws-"));
  const out = path.join(ws, "stages", "01_research", "output");
  fs.mkdirSync(out, { recursive: true });
  fs.mkdirSync(path.join(ws, "stages", "02_spec", "output"), { recursive: true });
  fs.writeFileSync(path.join(out, "inventory.md"), "x");
  // No git and no stage.done event: the stage ends at its output's mtime.
  const t = new Date("2026-11-01T10:10:00.000Z");
  fs.utimesSync(path.join(out, "inventory.md"), t, t);
  return ws;
}

test("buildContextSnapshot: window and % from /context, summary row, baseline breakdown in the md", async () => {
  const ws = stagedWorkspace();
  const json = path.join(tmp, "context.json");
  fs.writeFileSync(json, JSON.stringify({ type: "result", result: REPORT }));
  await withSession(ws, `echo "$@" > "${tmp}/args"; cat "${json}"`, async () => {
    const s = await buildContextSnapshot(ws, "demo", { context_strategy: "icm" }, "shipped");
    assert.equal(s.schema, 1);
    assert.deepEqual(s.summary, {
      sessions: 1,
      maxPeakPct: 75,
      maxPeakTokens: 300_000,
      compactions: 1,
      contextStrategy: "icm",
    });
    assert.equal(s.sessions[0].window, 400_000);
    assert.equal(s.sessions[0].peak.pct, 75);
    assert.deepEqual(
      s.sessions[0].stageEnds.map((e) => e.stage),
      ["01_research"],
    );
    assert.equal(s.baselines[MODEL].memoryFiles.length, 2);
    assert.ok(!s.note);
    assert.equal(
      fs.readFileSync(path.join(tmp, "args"), "utf8").trim(),
      // disableAllHooks: the workspace's SessionEnd hook would otherwise reach the daemon.
      `-p /context --output-format json --no-session-persistence --settings {"disableAllHooks":true} --model ${MODEL}`,
    );
    const md = renderContextMd(s);
    assert.match(md, /^Context: peak 75% \(300\.0K \/ 400\.0K\), 1 compaction across 1 session$/m);
    assert.match(md, /^\| 1 \| 75% \| 300,000 \| 1 \| icm \|$/m);
    // 02_spec has no output yet, so the compaction falls after the last finished stage.
    assert.match(md, /^\| 3 \| 2026-11-01T10:21:00\.000Z \| — \| auto \| 300,000 \| 20,000 \|$/m);
    assert.match(md, /^\| 01_research \| .* \| 60,000 \|$/m);
    assert.match(md, /^\| Read \| 2 \| 1,100 \|$/m);
    assert.match(md, /^\| System prompt \| 2,800 \|$/m);
    assert.match(md, /^\| jira \| 2,000 \|$/m);
    assert.match(md, /^\| Project \| \/ws\/CLAUDE\.md \| 1,700 \|$/m);
  });
});

test("buildContextSnapshot: a failing claude leaves the breakdown out with a note, not an error", async () => {
  const ws = stagedWorkspace();
  await withSession(ws, "echo nope >&2; exit 1", async () => {
    const s = await buildContextSnapshot(ws, "demo", {}, "abandoned");
    assert.equal(s.baselines[MODEL], null);
    assert.equal(s.sessions[0].peak.pct, null);
    assert.equal(s.summary.maxPeakPct, null);
    assert.equal(s.summary.contextStrategy, null);
    assert.match(s.note, /^context breakdown not read: claude exited 1: nope$/);
    const md = renderContextMd(s);
    assert.match(md, /^Context: peak 300\.0K, 1 compaction across 1 session$/m);
    assert.match(md, /^Not read\.$/m);
  });
});
