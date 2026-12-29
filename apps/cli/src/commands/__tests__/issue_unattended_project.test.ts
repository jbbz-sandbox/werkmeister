import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import * as gc from "werkmeister-core/global_config";

import { unattendedCreateRefusal } from "../issue.js";

// SW-1443: an autonomous workspace with no issue_id refused every project, so it could file no follow-up.
// It now files in its own project (workspace.yml `project:`), else the machine's default project.
// The config is a temp file (WERKMEISTER_CONFIG_FILE), never the real ~/.werkmeister.
let tmp: string;
const prevConfig = process.env.WERKMEISTER_CONFIG_FILE;
const jira = (key: string, extra = {}) => ({
  tracker: { id: "jira", project: key, site: "https://x.atlassian.net", email: "a@x.org" },
  ...extra,
});

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "issue-unattended-project-")));
  process.env.WERKMEISTER_CONFIG_FILE = path.join(tmp, "config.yaml");
  gc.save({ projects: { werkmeister: jira("SW"), other: jira("OT"), home: jira("PS") } });
});
afterEach(() => {
  // Restored, not deleted: the runner may have pointed it at its own temp config.
  if (prevConfig === undefined) delete process.env.WERKMEISTER_CONFIG_FILE;
  else process.env.WERKMEISTER_CONFIG_FILE = prevConfig;
  fs.rmSync(tmp, { recursive: true, force: true });
});

function workspace(yml: string) {
  const ws = path.join(tmp, `ws-${Math.random().toString(36).slice(2)}`);
  fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
  fs.writeFileSync(path.join(ws, ".werkmeister", "workspace.yml"), `autonomous: true\n${yml}`);
  fs.writeFileSync(path.join(ws, "followup.md"), "body\n");
  return ws;
}
const create = (project: string, ws: string) =>
  unattendedCreateRefusal({ project, bodyFile: path.join(ws, "followup.md") }, ws);

it("SW-1557: files and links in its own project's known issues too, and in no other project's", () => {
  const ki = { known_issues: "KI" };
  gc.save({
    projects: {
      werkmeister: jira("SW", ki),
      other: jira("OT", { known_issues: "OK", default: true }),
    },
  });
  for (const ws of [workspace("project: werkmeister\n"), workspace("issue_id: SW-8\n")]) {
    expect(create("KI", ws)).toBeNull();
    expect(create("SW", ws)).toBeNull();
    for (const key of ["OK", "OT", "KIX"])
      expect(create(key, ws)).toMatch(
        new RegExp(`project \\(SW, or its known issues in KI\\), not '${key}'`),
      );
    const args = (more: Record<string, unknown>) =>
      unattendedCreateRefusal(
        { project: "KI", bodyFile: path.join(ws, "followup.md"), ...more },
        ws,
      );
    expect(args({ relates: ["SW-8", "KI-2"], blocks: ["KI-3"], blockedBy: ["KI-4"] })).toBeNull();
    for (const k of ["relates", "blocks", "blockedBy"])
      expect(args({ [k]: ["KI-2", "OK-1"] })).toMatch(/links only to .*, not 'OK-1'/);
    expect(args({ bodyFile: "-" })).toMatch(/Stdin is refused/);
    expect(args({ bodyFile: "/etc/hostname" })).toMatch(/must be a file inside the workspace/);
    expect(args({ bodyFile: path.join(ws, ".werkmeister", "workspace.yml") })).toMatch(/dot-path/);
  }
  // An issue no project holds falls back to the default, whose known issues are not this workspace's.
  expect(create("OK", workspace("issue_id: ZZ-1\n"))).toMatch(/\(ZZ\), not 'OK'/);
  // The right key on another site.
  const ws = workspace("issue_id: SW-8\n");
  const at = (site: string) =>
    unattendedCreateRefusal({ project: "KI", bodyFile: path.join(ws, "followup.md") }, ws, site);
  expect(at("https://x.atlassian.net")).toBeNull();
  expect(at("https://y.atlassian.net")).toMatch(
    /own project's Jira site \(https:\/\/x\.atlassian\.net\)/,
  );
});

it("SW-1557: projects sharing its own issue's key: refused when on two sites, not when on one", () => {
  const far = { ...jira("SW").tracker, site: "https://y.atlassian.net" };
  const ws = workspace("issue_id: SW-8\n");
  const at = (site: string) =>
    unattendedCreateRefusal({ project: "SW", bodyFile: path.join(ws, "followup.md") }, ws, site);
  gc.save({ projects: { werkmeister: jira("SW"), far: { tracker: far } } });
  for (const site of ["https://x.atlassian.net", "https://y.atlassian.net"])
    expect(at(site)).toMatch(/own project's Jira site \(projects on more than one site hold SW\)/);

  gc.save({ projects: { werkmeister: jira("SW"), second: jira("SW") } });
  expect(at("https://x.atlassian.net")).toBeNull();
  expect(at("https://y.atlassian.net")).toMatch(/Jira site \(https:\/\/x\.atlassian\.net\)/);
});

it("with no issue_id, files in the workspace's project, else the default project, and nowhere else", () => {
  const mapped = workspace("project: werkmeister\n");
  expect(create("SW", mapped)).toBeNull();
  expect(create("OT", mapped)).toMatch(/its project \(SW\), not 'OT'/);

  gc.save({ projects: { werkmeister: jira("SW"), other: jira("OT", { default: true }) } });
  // Its own project wins over a different default: the default is not a second allowed project.
  expect(create("OT", mapped)).toMatch(/its project \(SW\), not 'OT'/);
  const unmapped = workspace("");
  expect(create("OT", unmapped)).toBeNull();
  expect(create("SW", unmapped)).toMatch(/its project \(OT\), not 'SW'/);
  // A project: the config doesn't hold is refused, not swapped for the default.
  expect(create("OT", workspace("project: gone\n"))).toMatch(
    /\(workspace\.yml project: 'gone' is not in projects:\), not 'OT'/,
  );

  // No project: and no default: the only project, as issue search and ready pick it.
  gc.save({ projects: { werkmeister: jira("SW") } });
  expect(create("SW", unmapped)).toBeNull();
  expect(create("OT", unmapped)).toMatch(/its project \(SW\), not 'OT'/);
  gc.save({ projects: { werkmeister: jira("SW"), other: jira("OT") } });
  expect(create("SW", unmapped)).toMatch(/none set/);
  // A project with no Jira key (a catch-all) is named as such.
  gc.save({
    projects: {
      werkmeister: jira("SW"),
      wide: { tracker: { id: "jira", site: "https://x.atlassian.net", email: "a@x.org" } },
    },
  });
  expect(create("SW", workspace("project: wide\n"))).toMatch(
    /\(workspace\.yml project: 'wide' has no Jira key in projects:\), not 'SW'/,
  );
});
