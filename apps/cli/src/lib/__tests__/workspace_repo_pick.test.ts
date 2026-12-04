import { describe, expect, it } from "vitest";
import type { PromptSpec } from "werkmeister-core/global_config";
import type { Runner } from "werkmeister-core/machine_setup";
import { pickWorkspaceRepo } from "../workspace_repo_pick.js";

const MARKED = "The workspace-root repo for acme workspaces.";

/** gh for login octocat with org acme: acme has acme/ws-workspace, octocat has none. */
function gh(extra: Record<string, [number, string]> = {}): Runner & { calls: string[][] } {
  const table: Record<string, [number, string]> = {
    ...extra,
    "gh api user/orgs": [0, "acme\n"],
    "gh api user": [0, "octocat\n"],
    "gh repo list octocat": [0, "[]"],
    "gh repo list acme": [
      0,
      JSON.stringify([{ nameWithOwner: "acme/ws-workspace", pushedAt: "2026-11-26T00:00:00Z" }]),
    ],
    "gh api repos/acme/ws-workspace/readme": [0, MARKED],
    "gh repo create": [0, ""],
    git: [0, ""],
  };
  const calls: string[][] = [];
  const runner = ((cmd: string[]) => {
    calls.push(cmd);
    const line = cmd.join(" ");
    for (const [prefix, result] of Object.entries(table))
      if (line.startsWith(prefix)) return result;
    return [127, "command not found"] as [number, string];
  }) as Runner & { calls: string[][] };
  runner.calls = calls;
  return runner;
}

function harness(answers: string[], confirms: boolean[] = []) {
  const asked: { spec: PromptSpec; def: string }[] = [];
  const confirmed: string[] = [];
  const said: string[] = [];
  return {
    asked,
    confirmed,
    said,
    ask: async (spec: PromptSpec, def: string) => {
      asked.push({ spec, def });
      return answers.shift() ?? "";
    },
    confirm: async (q: string, def: boolean) => {
      expect(def).toBe(false);
      confirmed.push(q);
      return confirms.shift() ?? false;
    },
    say: (line: string) => said.push(line),
  };
}

const created = (r: { calls: string[][] }) =>
  r.calls.some((c) => c.join(" ").startsWith("gh repo create"));

describe("pickWorkspaceRepo", () => {
  it("a picked create entry is created after a yes", async () => {
    const runner = gh();
    const h = harness(["octocat/werkmeister-workspace"], [true]);
    expect(await pickWorkspaceRepo({ current: "", runner, ...h })).toBe(
      "octocat/werkmeister-workspace",
    );
    expect(h.confirmed).toEqual([
      "Create private GitHub repo octocat/werkmeister-workspace with the workspace scaffold?",
    ]);
    expect(created(runner)).toBe(true);
  });

  it("a declined create asks again", async () => {
    const runner = gh();
    const h = harness(["octocat/werkmeister-workspace", "acme/ws-workspace"], [false]);
    expect(await pickWorkspaceRepo({ current: "", runner, ...h })).toBe("acme/ws-workspace");
    expect(h.asked).toHaveLength(2);
    expect(created(runner)).toBe(false);
  });

  it("a failed create says why and asks again", async () => {
    const runner = gh();
    // The repo is created; only the push is refused.
    const failPush = ((cmd: string[]) =>
      cmd.includes("push") ? ([1, "denied"] as [number, string]) : runner(cmd)) as Runner;
    const h = harness(["octocat/werkmeister-workspace", "acme/ws-workspace"], [true]);
    expect(await pickWorkspaceRepo({ current: "", runner: failPush, ...h })).toBe(
      "acme/ws-workspace",
    );
    expect(h.said.some((l) => l.includes("denied"))).toBe(true);
  });

  it("a typed slug outside the list is returned with no confirm and no create", async () => {
    const runner = gh();
    const h = harness(["acme/other"]);
    expect(await pickWorkspaceRepo({ current: "", runner, ...h })).toBe("acme/other");
    expect(h.confirmed).toEqual([]);
    expect(created(runner)).toBe(false);
  });

  it("the current repo is the preselected default", async () => {
    const runner = gh();
    const h = harness(["jbbz-sandbox/werkmeister-workspace"]);
    await pickWorkspaceRepo({ current: "jbbz-sandbox/werkmeister-workspace", runner, ...h });
    const { spec, def } = h.asked[0];
    expect(def).toBe("jbbz-sandbox/werkmeister-workspace");
    expect(spec.choicesFn?.()[0]).toBe("jbbz-sandbox/werkmeister-workspace");
    expect(spec.choiceLabelsFn?.()["jbbz-sandbox/werkmeister-workspace"]).toBe(
      "jbbz-sandbox/werkmeister-workspace (current)",
    );
  });
});
