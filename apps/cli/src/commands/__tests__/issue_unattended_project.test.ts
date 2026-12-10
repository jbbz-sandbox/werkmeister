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
