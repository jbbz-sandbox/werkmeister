/** SW-1013: with `--jira`, `--issue` takes a Jira key, and the workspace asks the fake Jira for it. */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { expect, it } from "vitest";
import { fixturePreset, seedFixture } from "werkmeister-core/fixture_workspace";
import YAML from "yaml";

import { parse } from "../../commands/fixture.js";

it("takes a Jira key with --jira, in either order", () => {
  expect(parse(["--jira", "--issue", "SW-595", "issue", "view"]).opts?.issue).toBe("SW-595");
  expect(parse(["--issue", "SW-595", "--jira", "issue", "view"]).opts?.issue).toBe("SW-595");
});

it("refuses a key without --jira, and anything that only starts or ends like one", () => {
  expect(parse(["--issue", "SW-595", "issue", "view"])).toEqual({ bad: "--issue" });
  for (const ref of ["SW-595; x", "-x", "sw-595", "S-1", "SW-", "SW-595\n", "x SW-595", "SW-595#1"])
    expect(parse(["--jira", "--issue", ref, "issue", "view"]), ref).toEqual({ bad: "--issue" });
});

it("seeds the key under the Jira project, and a GitHub ref still under the GitHub one", () => {
  const seeded = (issue: string) => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fixture-key-")));
    try {
      const fx = seedFixture(root, fixturePreset({ issue, jira: "http://127.0.0.1:9" }));
      const yml = path.join(fx.workspace, ".werkmeister/workspace.yml");
      const { issue_id, project } = YAML.parse(fs.readFileSync(yml, "utf8"));
      return [issue_id, project];
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  };
  expect(seeded("SW-595")).toEqual(["SW-595", "sw"]);
  expect(seeded("o/app#1")).toEqual(["o/app#1", "fixture"]);
});
