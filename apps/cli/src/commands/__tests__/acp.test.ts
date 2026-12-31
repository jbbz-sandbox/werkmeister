import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAcpRelay } from "werkmeister-core/acp_relay";
import { agentOf, conversationOn, DEFAULT_AGENT, run } from "../acp.js";

vi.mock("werkmeister-core/acp_relay", () => ({ runAcpRelay: vi.fn(async () => 0) }));

describe("internal acp: whether it sends the conversation (SW-1644)", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "acp-config-"));
    vi.stubEnv("WERKMEISTER_CONFIG_FILE", path.join(dir, "config.yaml"));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("is on with no config file", () => {
    expect(conversationOn()).toBe(true);
  });

  it.each([
    ["version: 1\n", true],
    ["acp_conversation: true\n", true],
    ["acp_conversation: false\n", false],
    ['acp_conversation: "false"\n', false],
    ["acp_conversation: off\n", false],
    ["acp_conversation:\n", false],
    ["{{bad", false],
  ])("reads %j as %s", (yaml, on) => {
    fs.writeFileSync(path.join(dir, "config.yaml"), yaml);
    expect(conversationOn()).toBe(on);
  });

  it.each([
    ["version: 1\n", "function"],
    ["acp_conversation: false\n", "undefined"],
  ])("run with %j hands the relay an emitEntry that is a %s", async (yaml, type) => {
    fs.writeFileSync(path.join(dir, "config.yaml"), yaml);
    const exit = vi.spyOn(process, "exit").mockReturnValue(undefined as never);
    await run([]);
    exit.mockRestore();
    expect(typeof vi.mocked(runAcpRelay).mock.lastCall?.[0].emitEntry).toBe(type);
  });
});

describe("internal acp: which agent it runs", () => {
  it("runs claude-agent-acp when nothing names an agent", () => {
    expect(agentOf([])).toEqual({ command: DEFAULT_AGENT, args: [] });
    expect(agentOf(["--"])).toEqual({ command: DEFAULT_AGENT, args: [] });
  });

  it("runs the agent after --, its own flags untouched", () => {
    expect(agentOf(["--", "opencode", "acp", "--port", "1"])).toEqual({
      command: "opencode",
      args: ["acp", "--port", "1"],
    });
  });

  it("asks for help with -h or --help only before --", () => {
    expect(agentOf(["--help"])).toBe("help");
    expect(agentOf(["-h"])).toBe("help");
    expect(agentOf(["--", "agent", "--help"])).toEqual({ command: "agent", args: ["--help"] });
  });
});
