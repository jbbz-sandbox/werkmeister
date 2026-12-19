import { describe, expect, it } from "vitest";
import { agentOf, DEFAULT_AGENT } from "../acp.js";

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
