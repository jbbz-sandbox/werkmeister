/**
 * What a session's first turn is made of (SW-1747), read from the request records Claude Code writes
 * to the transcript before it. That format is internal to Claude Code (read from 2.1.358): anything
 * unexpected gives null, "breakdown unavailable". Only names and sizes leave this file, never text.
 */

export interface StartingItem {
  name: string;
  estTokens: number;
}
export interface StartingPart extends StartingItem {
  items: StartingItem[];
}
export interface StartingGroup extends StartingItem {
  parts: StartingPart[];
}
export interface StartingContext {
  method: string;
  groups: StartingGroup[];
  /** The measured total minus the estimates; negative when they exceed it. */
  notRecorded: number;
  /** The transcript holds a placeholder where the account memory text was sent. */
  accountMemoryOmitted: boolean;
}

/** An `api-request*` transcript line. */
export interface RequestRecord {
  type?: string;
  hash?: string;
  shapeHash?: string;
  keep?: number;
  tail?: string[];
  shape?: { system: Array<{ text: string }>; tools: Tool[] };
  message?: { role?: string; content: string | Array<{ type?: string; text: string }> };
}
interface Tool {
  name: string;
  description?: string;
  input_schema?: unknown;
  defer_loading?: boolean;
}

// Measured on 2.1.358: 104,994 characters of tools and system prompt were billed as 34,693 tokens.
// Changing it breaks comparison with every earlier report.
const CHARS_PER_TOKEN = 3;

type Where = readonly [group: string, part: string];
const GROUPS = [
  "Memory",
  "Other tools",
  "Skills and plugins",
  "Claude Code",
  "Project",
  "Other",
] as const;
const SKILLS: Where = ["Skills and plugins", "skill list"];
const AGENTS: Where = ["Skills and plugins", "agent list"];
const FILES: Where = ["Project", "instruction files"];
const REMINDERS: Where = ["Claude Code", "reminders"];
const MEMORY_LIST: Where = ["Memory", "project memory list"];

/** The line that opens each section of a message. */
const SECTIONS: ReadonlyArray<readonly [opening: string, where: Where]> = [
  ["SessionStart hook additional context:", ["Skills and plugins", "SessionStart hook text"]],
  ["You have been invoked in the following environment:", REMINDERS],
  ["The following deferred tools are now available", ["Other tools", "names of deferred tools"]],
  ["The following MCP servers are still connecting", REMINDERS],
  ["Available agent types for the Agent tool:", AGENTS],
  ["When you launch multiple agents for independent work,", REMINDERS],
  ["# MCP Server Instructions", ["Skills and plugins", "MCP server instructions"]],
  ["The following skills are available for use with the Skill tool:", SKILLS],
  ["The skills below are served by MCP servers.", SKILLS],
  ["End of the skills that MCP servers serve.", REMINDERS],
  ["This list is shortened to save room:", REMINDERS],
  ["While auto mode is active:", REMINDERS],
  ["Today's date is ", REMINDERS],
  ["Codebase and user instructions are shown below.", FILES],
  ["Auto-memory is shown below.", MEMORY_LIST],
  ["The list ends here.", MEMORY_LIST],
];

const LIST_ITEM = /^- ([\w.:@/-]+?(?: \([\w-]+\))?)(?:: |$)/;
// The kind in brackets is checked so that a line of a file's own text isn't printed as a path.
const FILE_ITEM =
  /^Contents of ((?:[/~]|[A-Za-z]:[\\/]).*) \([^()]*(?:instructions|memory)[^()]*\):$/;
const HEADING = "(heading)";
const PLACEHOLDER = "[Request-replay record:";

/** Characters by group, part and item. */
class Sizes {
  private readonly chars = new Map<string, Map<string, Map<string, number>>>();

  add([group, part]: Where, item: string, chars: number): void {
    const parts = this.chars.get(group) ?? new Map<string, Map<string, number>>();
    const items = parts.get(part) ?? new Map<string, number>();
    items.set(item, (items.get(item) ?? 0) + chars);
    parts.set(part, items);
    this.chars.set(group, parts);
  }

  groups(): StartingGroup[] {
    const sum = (rows: StartingItem[]) => rows.reduce((n, r) => n + r.estTokens, 0);
    const largestFirst = <T extends StartingItem>(rows: T[]) =>
      rows.sort((a, b) => b.estTokens - a.estTokens);
    return GROUPS.flatMap((name) => {
      const parts = [...(this.chars.get(name) ?? [])].map(([part, sizes]) => {
        const items = [...sizes].map(([item, chars]) => ({
          name: item,
          estTokens: Math.round(chars / CHARS_PER_TOKEN),
        }));
        return { name: part, estTokens: sum(items), items: largestFirst(items) };
      });
      return parts.length ? [{ name, estTokens: sum(parts), parts: largestFirst(parts) }] : [];
    });
  }
}

function addTool(sizes: Sizes, tool: Tool): void {
  // Listed in the request but not loaded into the context.
  if (tool.defer_loading) return;
  const { name } = tool;
  const chars =
    name.length + (tool.description ?? "").length + JSON.stringify(tool.input_schema ?? "").length;
  const server = /^mcp__(.+?)__/.exec(name)?.[1];
  if (server === "memory") sizes.add(["Memory", "tools"], name, chars);
  else sizes.add(["Other tools", server ?? "built-in"], name, chars);
}

function addSystemPrompt(sizes: Sizes, text: string): void {
  const start = text.search(/^(# Memory tools|<user_memory>)$/m);
  const close = text.indexOf("</user_memory>");
  let memory = 0;
  if (start >= 0 && close > start) {
    // The memory rules go on after the tag, up to the next top-level heading.
    const next = text.slice(close).search(/^# /m);
    memory = (next < 0 ? text.length : close + next) - start;
    sizes.add(["Memory", "instructions"], "instructions", memory);
  }
  sizes.add(["Claude Code", "system prompt"], "system prompt", text.length - memory);
}

// shortcut: a section with an unknown opening line counts with the one before it, and a `- word: `
// line inside a skill's or agent's description reads as an item of its own; add an opening line to
// SECTIONS when a Claude Code release adds one, and check names against its listings if fakes show up.
function addSections(sizes: Sizes, text: string, start: Where): void {
  let where = start;
  let item = where[1];
  for (const line of text.split(/(?<=\n)/)) {
    const bare = line.trimEnd();
    // Instruction files fill the rest of their text, and one may hold a line that opens a section.
    const section =
      where === FILES ? undefined : SECTIONS.find(([opening]) => bare.startsWith(opening))?.[1];
    if (section) {
      where = section;
      item = section === SKILLS || section === AGENTS || section === FILES ? HEADING : section[1];
    } else if (where === SKILLS || where === AGENTS) item = LIST_ITEM.exec(bare)?.[1] ?? item;
    else if (where === FILES) item = FILE_ITEM.exec(bare)?.[1] ?? item;
    if (where === FILES && item === HEADING) sizes.add(REMINDERS, REMINDERS[1], line.length);
    else sizes.add(where, item, line.length);
  }
}

/** The shape and messages the first request sent; without its own record, all that were written. */
function firstRequest(records: RequestRecord[]) {
  const request = records.filter((r) => r.type === "api-request").at(-1);
  const shapes = records.filter((r) => r.type === "api-request-shape");
  const blobs = new Map(
    records.filter((r) => r.type === "api-request-blob").map((r) => [r.hash, r.message]),
  );
  if (!request) return { shape: shapes.at(-1)?.shape, messages: [...blobs.values()] };
  // `keep` counts messages reused from an earlier request, which these records may not hold.
  if (request.keep || !request.tail) return { shape: undefined, messages: [] };
  return {
    shape: shapes.find((s) => s.shapeHash === request.shapeHash)?.shape,
    messages: request.tail.map((hash) => blobs.get(hash)),
  };
}

/** *records* are the `api-request*` lines before the first turn, *total* that turn's tokens. */
export function startingContext(records: RequestRecord[], total: number): StartingContext | null {
  const sizes = new Sizes();
  let accountMemoryOmitted = false;
  try {
    const { shape, messages } = firstRequest(records);
    // A total of 0 is a call that failed: there is nothing to split.
    if (!total || !shape || !messages.length) return null;
    for (const tool of shape.tools) addTool(sizes, tool);
    for (const block of shape.system) addSystemPrompt(sizes, block.text);
    for (const message of messages) {
      if (!message) return null;
      const { role, content } = message;
      const texts =
        typeof content === "string"
          ? [content]
          : content.filter((p) => p.type === "text").map((p) => p.text);
      for (const text of texts) {
        if (text.startsWith(PLACEHOLDER)) accountMemoryOmitted = true;
        else if (role === "system") addSections(sizes, text, ["Other", "other text"]);
        else if (text.startsWith("<system-reminder>")) addSections(sizes, text, REMINDERS);
        else sizes.add(["Project", "starting prompt"], "starting prompt", text.length);
      }
    }
  } catch {
    // A field with another type than the one read above: the format changed.
    return null;
  }
  const groups = sizes.groups();
  const notRecorded = total - groups.reduce((n, g) => n + g.estTokens, 0);
  // A field that is no string can still have no length, which gives NaN and no error above.
  if (!Number.isFinite(notRecorded)) return null;
  return { method: `characters / ${CHARS_PER_TOKEN}`, groups, notRecorded, accountMemoryOmitted };
}
