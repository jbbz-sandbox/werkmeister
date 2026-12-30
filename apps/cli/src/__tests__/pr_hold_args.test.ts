/**
 * SW-1696: `pr hold [repo] "<reason>"` and `pr hold [repo] --done` share two positionals, so the built CLI
 * is run to see which one each value lands in. The workspace has no PR file, so every run stops before `gh`.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";

const MAIN = path.resolve(fileURLToPath(import.meta.url), "../../../dist/main.js");
let home: string;
let ws: string;

beforeAll(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "pr-hold-args-"));
  ws = path.join(home, "features", "ws");
  for (const d of [path.join(home, "stub"), path.join(home, ".werkmeister"), `${ws}/.werkmeister`])
    fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(
    path.join(home, ".werkmeister", "config.yaml"),
    `version: 1\npaths:\n  workspaces_root: ${path.dirname(ws)}\n`,
  );
  fs.writeFileSync(path.join(ws, ".werkmeister", "workspace.yml"), "feature: ws\n");
});
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

it.each([
  [["the race"], "refused: no open PR (a PR file"],
  [["app", "the race"], "refused: no open PR for app (a PR file"],
  [["--done"], "refused: no open PR (a PR file"],
  [["app", "--done"], "refused: no open PR for app (a PR file"],
  [[], "Usage: werkmeister pr hold"],
  [["app", "the race", "--done"], "Usage: werkmeister pr hold"],
])("pr hold %j → %s", (args, expected) => {
  const r = spawnSync(process.execPath, [MAIN, "pr", "hold", ...args], {
    cwd: ws,
    encoding: "utf8",
    env: {
      DOCKER_HOST: "unix:///nonexistent/w9r-test.sock",
      WERKMEISTER_HOST: "http://127.0.0.1:65535",
      WERKMEISTER_TEMP_HOME: home,
      PATH: path.join(home, "stub"),
      HOME: home,
    },
  });
  expect(r.stdout + r.stderr).toContain(expected);
  expect(r.status).toBe(1);
});
