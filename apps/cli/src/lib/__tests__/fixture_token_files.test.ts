/** SW-1635: no file flag reads a file init writes the workspace token to, in the workspace or in a code worktree. */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { WORKSPACE_TOKEN_FILES } from "werkmeister-core/workspace_token";

import { inside } from "../fixture_paths.js";

let ws: string;
beforeAll(() => {
  ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fixture-token-")));
  vi.stubEnv("WERKMEISTER_FIXTURE_WORKSPACE", ws);
});
afterAll(() => {
  vi.unstubAllEnvs();
  fs.rmSync(ws, { recursive: true, force: true });
});

const put = (rel: string) => {
  fs.mkdirSync(path.dirname(path.join(ws, rel)), { recursive: true });
  fs.writeFileSync(path.join(ws, rel), "x");
  return rel;
};

it.each(["", "code/app", "app"])("refuses each listed file under %j", (dir) => {
  for (const file of Object.values(WORKSPACE_TOKEN_FILES)) {
    const rel = put(path.join(dir, file));
    expect(inside(ws, rel), rel).toBeNull();
    // From the worktree's own folder, as a flag resolves it.
    expect(inside(path.join(ws, dir), file), rel).toBeNull();
  }
});

it("still reads a file whose name only ends like one", () => {
  for (const rel of ["code/app/my.werkmeister/token", "x.cursor/mcp.json", "docs/token"])
    expect(inside(ws, put(rel)), rel).toBe(path.join(ws, rel));
});
