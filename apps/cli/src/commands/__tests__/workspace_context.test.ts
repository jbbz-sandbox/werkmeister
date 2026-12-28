/** SW-1090: `werkmeister workspace context` prints the run's peak % and compactions before close-out, and writes nothing. */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { run } from "../workspace_context.js";

const REPORT =
  "## Context Usage\n\n**Model:** claude-opus-5-5\n**Tokens:** 26.8k / 400k (7%)\n\n### Estimated usage by category\n\n| Category | Tokens | Percentage |\n|---|---|---|\n| Skills | 10k | 2.5% |\n";
const turn = (at: string, tokens: number) => ({
  type: "assistant",
  timestamp: at,
  message: { model: "claude-opus-5-5", usage: { input_tokens: tokens }, content: [] },
});

let tmp: string;
let ws: string;
let out: string;

beforeEach(() => {
  // realpath: the transcript folder is named after the workspace's resolved path.
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ws-context-")));
  ws = path.join(tmp, "demo");
  fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
  fs.writeFileSync(
    path.join(ws, ".werkmeister", "workspace.yml"),
    "context_strategy: icm\nissue_id: SW-1\n",
  );
  const project = path.join(tmp, ".claude", "projects", ws.replace(/[^a-zA-Z0-9]/g, "-"));
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(
    path.join(project, "s1.jsonl"),
    [
      turn("2026-11-01T10:00:00.000Z", 60_000),
      turn("2026-11-01T10:10:00.000Z", 340_000),
      {
        type: "system",
        subtype: "compact_boundary",
        timestamp: "2026-11-01T10:11:00.000Z",
        compactMetadata: { trigger: "auto", preTokens: 340_000, postTokens: 20_000 },
      },
    ]
      .map((l) => JSON.stringify(l))
      .join("\n"),
  );
  const claude = path.join(tmp, "claude");
  fs.writeFileSync(path.join(tmp, "report.json"), JSON.stringify({ result: REPORT }));
  fs.writeFileSync(claude, `#!/bin/sh\ncat "${tmp}/report.json"\n`, { mode: 0o755 });
  vi.stubEnv("HOME", tmp);
  vi.stubEnv("CLAUDE_BIN", claude);
  vi.stubEnv("WERKMEISTER_CONFIG_FILE", path.join(tmp, "config.yaml"));
  vi.spyOn(process, "cwd").mockReturnValue(ws);
  out = "";
  vi.spyOn(console, "log").mockImplementation((s: string) => {
    out += `${s}\n`;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true });
});

it("prints the peak % and compactions with no postmortem.md, and writes no file", async () => {
  const before = fs.readdirSync(ws, { recursive: true }).sort();
  await run({});
  expect(out).toMatch(/^Context: peak 85% \(340\.0K \/ 400\.0K\), 1 compaction across 1 session$/m);
  expect(out).toMatch(/\(from \/context now\)/);
  expect(fs.readdirSync(ws, { recursive: true }).sort()).toEqual(before);
});

it("--json prints the snapshot, marked open", async () => {
  await run({ json: true });
  const s = JSON.parse(out);
  expect(s).toMatchObject({
    workspace: "demo",
    ticket: "SW-1",
    outcome: "open",
    summary: { maxPeakPct: 85, compactions: 1, contextStrategy: "icm" },
  });
});

it("refuses outside a workspace", async () => {
  vi.mocked(process.cwd).mockReturnValue(tmp);
  vi.spyOn(process, "exit").mockImplementation(((code: number) => {
    throw new Error(`exit ${code}`);
  }) as never);
  await expect(run({})).rejects.toThrow("exit 1");
  expect(out).toBe("");
});
