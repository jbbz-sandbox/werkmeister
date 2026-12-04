/**
 * `overrides.workspace_repo` — the GitHub repo `machine setup` configures.
 *
 * It has no built-in owner: werkmeister is run by whichever org installs it, so an
 * unconfigured machine must resolve to nothing rather than to someone else's account.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as gc from "werkmeister-core/global_config";

let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gh-cfg-"));
  process.env.WERKMEISTER_CONFIG_FILE = path.join(tmp, "config.yaml");
});
afterEach(() => {
  delete process.env.WERKMEISTER_CONFIG_FILE;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("loadWorkspaceRepo", () => {
  it("is empty on an unconfigured machine", () => {
    expect(gc.loadWorkspaceRepo()).toBe("");
  });

  it("reads overrides.workspace_repo", () => {
    gc.save({ overrides: { workspace_repo: " acme/sandbox-workspace " } });
    expect(gc.loadWorkspaceRepo()).toBe("acme/sandbox-workspace");
  });
});
