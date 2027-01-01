import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { type SandboxHome, useSandboxHome } from "../../lib/__tests__/helpers/sandbox_home.js";
import { unattendedCreateRefusal } from "../issue.js";

// SW-1705: the refusals name the config's projects, so a host's own (this one) would change them.
const HOST_CONFIG = `version: 1
projects:
  host:
    tracker: { id: jira, project: SW, site: "https://x.atlassian.net", email: a@x.org }
    known_issues: KI
`;
let host: string;
let home: SandboxHome;
beforeEach(() => {
  home = useSandboxHome();
  host = fs.mkdtempSync(path.join(os.tmpdir(), "issue-unattended-host-"));
  fs.mkdirSync(path.join(host, ".werkmeister"));
  fs.writeFileSync(path.join(host, ".werkmeister", "config.yaml"), HOST_CONFIG);
  vi.stubEnv("HOME", host);
});
afterEach(() => {
  home.cleanup();
  vi.unstubAllEnvs();
  fs.rmSync(host, { recursive: true, force: true });
});

// SW-815: the pre-approved `issue create --relates <own issue>:*` posts only a workspace file, in its own project.
function workspace(yml: string) {
  const ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "issue-unattended-")));
  fs.mkdirSync(path.join(ws, ".werkmeister"));
  fs.writeFileSync(path.join(ws, ".werkmeister", "workspace.yml"), yml);
  fs.writeFileSync(path.join(ws, "followup.md"), "body\n");
  return ws;
}

it("an autonomous workspace files a workspace file in its own issue's project, nothing else", () => {
  const ws = workspace("autonomous: true\nissue_id: SW-855\n");
  const outside = path.join(os.tmpdir(), `issue-unattended-secret-${process.pid}`);
  fs.writeFileSync(outside, "token\n");
  fs.symlinkSync(outside, path.join(ws, "link.md"));
  const args = (project: string, bodyFile: string) => ({ project, bodyFile });
  expect(unattendedCreateRefusal(args("sw", path.join(ws, "followup.md")), ws)).toBeNull();
  expect(unattendedCreateRefusal(args("OTHER", path.join(ws, "followup.md")), ws)).toMatch(
    /own issue's project \(SW\)/,
  );
  for (const bodyFile of ["-", outside, path.join(ws, "link.md"), path.join(ws, "missing.md")])
    expect(unattendedCreateRefusal(args("SW", bodyFile), ws)).toMatch(/inside the workspace/);
  fs.rmSync(outside);
});

it("SW-1460: a body file under a dot-path is refused, a symlink to one too; a plain file in a subfolder is not", () => {
  const ws = workspace("autonomous: true\nissue_id: SW-855\n");
  fs.writeFileSync(path.join(ws, ".env.werkmeister-core"), "TOKEN=x\n");
  fs.mkdirSync(path.join(ws, "notes"));
  fs.writeFileSync(path.join(ws, "notes", "followup.md"), "body\n");
  fs.symlinkSync(path.join(ws, ".env.werkmeister-core"), path.join(ws, "notes", "env.md"));
  const refuse = (bodyFile: string) => unattendedCreateRefusal({ project: "SW", bodyFile }, ws);
  for (const bodyFile of [
    path.join(ws, ".env.werkmeister-core"),
    path.join(ws, ".werkmeister", "workspace.yml"),
    path.join(ws, "notes", "env.md"),
  ])
    expect(refuse(bodyFile), bodyFile).toMatch(/may not be under a dot-path/);
  expect(refuse(path.join(ws, "notes", "followup.md"))).toBeNull();
  expect(refuse(path.join(ws, "followup.md"))).toBeNull();
});

it("SW-1460: --relates links only to issues in the workspace's own project", () => {
  const ws = workspace("autonomous: true\nissue_id: SW-855\n");
  const create = (relates: string[]) =>
    unattendedCreateRefusal({ project: "SW", bodyFile: path.join(ws, "followup.md"), relates }, ws);
  expect(create(["SW-855", "sw-1"])).toBeNull();
  expect(create(["SW-855", "OT-12"])).toMatch(
    /links only to issues in its own issue's project \(SW\), not 'OT-12'/,
  );
  expect(create(["SWX-1"])).toMatch(/not 'SWX-1'/);
});

it("SW-1588: --blocks and --blocked-by write only on issues in the workspace's own project too", () => {
  const ws = workspace("autonomous: true\nissue_id: SW-855\n");
  const create = (links: Record<string, string[]>) =>
    unattendedCreateRefusal(
      { project: "SW", bodyFile: path.join(ws, "followup.md"), relates: ["SW-855"], ...links },
      ws,
    );
  expect(create({ blocks: ["SW-1"], blockedBy: ["sw-2"] })).toBeNull();
  expect(create({ blocks: ["OT-1"] })).toMatch(/not 'OT-1'/);
  expect(create({ blocks: ["SW-1"], blockedBy: ["OT-2"] })).toMatch(/not 'OT-2'/);
});

it("SW-1036: stdin is refused in an autonomous workspace, and the help says so", () => {
  const ws = workspace("autonomous: true\nissue_id: SW-855\n");
  expect(unattendedCreateRefusal({ project: "SW", bodyFile: "-" }, ws)).toMatch(
    /Stdin is refused here: write the body to a file in the workspace/,
  );
  const main = fs.readFileSync(path.join(import.meta.dirname, "..", "..", "main.ts"), "utf8");
  expect(main).toContain("(- for stdin, except in an autonomous workspace)");
});

it("a person's workspace, or no workspace, is not limited", () => {
  const args = { project: "OTHER", bodyFile: "-" };
  expect(unattendedCreateRefusal(args, workspace("issue_id: SW-855\n"))).toBeNull();
  expect(unattendedCreateRefusal(args, null)).toBeNull();
});
