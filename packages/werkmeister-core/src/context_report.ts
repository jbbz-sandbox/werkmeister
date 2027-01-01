/**
 * `claude -p /context`, read and parsed. Apart from context_snapshot.ts so the hook's context warning
 * (SW-1780) can use it without an import cycle.
 */
import { resolveClaudeBin } from "./harness/claude/cli.js";
import { runCapture } from "./tool_bins.js";

export interface ContextBaseline {
  model: string | null;
  window: number | null;
  categories: Array<{ name: string; tokens: number }>;
  mcpServers: Array<{ server: string; tokens: number }>;
  mcpTools: Array<{ tool: string; server: string; tokens: number }>;
  memoryFiles: Array<{ type: string; path: string; tokens: number }>;
  agents: Array<{ name: string; tokens: number }>;
  skills: Array<{ name: string; tokens: number }>;
}

/** `/context` counts: `741`, `2.8k`, `~100`, `1m`. */
function parseCount(s: string): number | null {
  const m = /^~?([\d.]+)\s*([km]?)$/i.exec(s.trim());
  if (!m) return null;
  const mult = { "": 1, k: 1e3, m: 1e6 }[(m[2] ?? "").toLowerCase()] ?? 1;
  return Math.round(Number(m[1]) * mult);
}

/** Parse the markdown `claude -p /context` prints (Claude Code 2.1.330's layout). */
export function parseContextReport(md: string): ContextBaseline {
  const sections = new Map<string, string[][]>();
  let rows: string[][] | null = null;
  for (const line of md.split("\n")) {
    const h = /^###\s+(.*)$/.exec(line);
    if (h) sections.set(h[1]?.trim() ?? "", (rows = []));
    else if (rows && line.startsWith("|") && !/^\|[\s|:-]+\|$/.test(line))
      rows.push(
        line
          .slice(1, -1)
          .split("|")
          .map((c) => c.trim()),
      );
  }
  // Each table's first row is its header.
  const table = (name: string) => (sections.get(name) ?? []).slice(1);
  const counted = <T>(name: string, at: number, make: (r: string[], tokens: number) => T) =>
    table(name).flatMap((r) => {
      const n = parseCount(r[at] ?? "");
      return n == null ? [] : [make(r, n)];
    });
  const tokensLine = /\*\*Tokens:\*\*\s*\S+\s*\/\s*(\S+)/.exec(md);
  const mcpTools = counted("MCP Tools", 2, (r, tokens) => ({
    tool: r[0] ?? "",
    server: r[1] ?? "",
    tokens,
  }));
  const servers = new Map<string, number>();
  for (const t of mcpTools) servers.set(t.server, (servers.get(t.server) ?? 0) + t.tokens);
  return {
    model: /\*\*Model:\*\*\s*(\S+)/.exec(md)?.[1] ?? null,
    window: tokensLine?.[1] ? parseCount(tokensLine[1]) : null,
    categories: counted("Estimated usage by category", 1, (r, tokens) => ({
      name: r[0] ?? "",
      tokens,
    })),
    mcpServers: [...servers]
      .map(([server, tokens]) => ({ server, tokens }))
      .sort((a, b) => b.tokens - a.tokens),
    mcpTools,
    memoryFiles: counted("Memory Files", 2, (r, tokens) => ({
      type: r[0] ?? "",
      path: r[1] ?? "",
      tokens,
    })),
    agents: counted("Custom Agents", 2, (r, tokens) => ({ name: r[0] ?? "", tokens })),
    skills: counted("Skills", 2, (r, tokens) => ({ name: r[0] ?? "", tokens })),
  };
}

/**
 * `/context` for *model* in *ws*: free (no model turn); --no-session-persistence leaves no
 * transcript, and disableAllHooks keeps the workspace's SessionEnd hook from asking the daemon to
 * stop its containers mid close-out.
 */
// shortcut: close-out takes runCapture's 120 s per model, one after another; shorten it if a hung claude stalls close-outs.
export async function readBaseline(
  ws: string,
  model: string,
  timeoutMs?: number,
): Promise<ContextBaseline> {
  const r = await runCapture(
    await resolveClaudeBin(),
    [
      "-p",
      "/context",
      "--output-format",
      "json",
      "--no-session-persistence",
      "--settings",
      '{"disableAllHooks":true}',
      "--model",
      model,
    ],
    ws,
    {},
    timeoutMs,
  );
  if (r.code !== 0)
    throw new Error(`claude exited ${r.code}: ${r.stderr.trim().split("\n")[0] ?? ""}`);
  const report = JSON.parse(r.stdout)?.result;
  if (typeof report !== "string" || !report.includes("**Tokens:**"))
    throw new Error("no /context report in claude's output");
  return parseContextReport(report);
}
