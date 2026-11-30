// The spike's two side effects: read the workspace tree, run a lifecycle command.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { getWorkspaceStatuses, listWorkspaces } from "werkmeister-core";
import { ARGV } from "werkmeister-vscode/src/argv.ts";
import { buildTree, type WsNode } from "werkmeister-vscode/src/build-tree.ts";

const BIN = process.env.WERKMEISTER_BIN ?? "werkmeister";

// shortcut: in-process reads, with no intercepts, PRs or resource usage; the VS Code view gets those from the daemon. Add them if the cards need them.
export async function load(): Promise<WsNode[]> {
  const [{ workspaces }, { statuses, infra }] = await Promise.all([
    listWorkspaces(),
    getWorkspaceStatuses(),
  ]);
  return buildTree(workspaces, statuses, null, [process.cwd()], {
    lifecycles: new Map(workspaces.map((w) => [w.name, w.lifecycle])),
    infra,
  });
}

export async function run(action: "pause" | "resume", cwd: string): Promise<string> {
  const { stdout, stderr } = await promisify(execFile)(BIN, ARGV.lifecycle(action), { cwd });
  const lines = `${stdout}${stderr}`.trim().split("\n");
  return lines.at(-1) || `${action} done`;
}
