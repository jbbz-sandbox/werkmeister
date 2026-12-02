import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, expect, it } from "vitest";

import { bodyFilePath, unattendedCreateRefusal } from "../issue.js";

// SW-1372: an autonomous workspace's `issue create --body-file stages/.../<file>.md`, a relative path
// inside the workspace, was refused as "not inside the workspace"; the absolute path filed.
const cwd = process.cwd();
afterEach(() => process.chdir(cwd));

function workspace() {
  const ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "issue-body-rel-")));
  fs.mkdirSync(path.join(ws, ".werkmeister"));
  fs.writeFileSync(
    path.join(ws, ".werkmeister", "workspace.yml"),
    "autonomous: true\nissue_id: SW-1\n",
  );
  fs.mkdirSync(path.join(ws, "stages", "03_implement", "output"), { recursive: true });
  fs.writeFileSync(path.join(ws, "stages", "03_implement", "output", "followup.md"), "body\n");
  fs.mkdirSync(path.join(ws, "werkmeister"));
  return ws;
}

const rel = path.join("stages", "03_implement", "output", "followup.md");

it("a relative --body-file inside the workspace, run from its root, is accepted", () => {
  const ws = workspace();
  process.chdir(ws);
  expect(unattendedCreateRefusal({ project: "SW", bodyFile: rel }, ws)).toBeNull();
});

// The reported refusal: the shell's cwd was a folder below the root (a code worktree), where the path is missing.
it("from a folder below the root, a workspace-relative --body-file is read from the root and accepted", () => {
  const ws = workspace();
  process.chdir(path.join(ws, "werkmeister"));
  const bodyFile = bodyFilePath(rel, ws);
  expect(bodyFile).toBe(path.join(ws, rel));
  expect(unattendedCreateRefusal({ project: "SW", bodyFile }, ws)).toBeNull();
});

it("a file in neither place is refused naming the path it looked at", () => {
  const ws = workspace();
  process.chdir(path.join(ws, "werkmeister"));
  const bodyFile = bodyFilePath("missing.md", ws);
  expect(unattendedCreateRefusal({ project: "SW", bodyFile }, ws)).toContain(
    `No file at ${path.join(ws, "missing.md")}`,
  );
});

it("a path found from the cwd, an absolute path, stdin and no workspace are left as given", () => {
  const ws = workspace();
  process.chdir(ws);
  expect(bodyFilePath(rel, ws)).toBe(rel);
  expect(bodyFilePath("/abs/x.md", ws)).toBe("/abs/x.md");
  expect(bodyFilePath("-", ws)).toBe("-");
  expect(bodyFilePath("missing.md", null)).toBe("missing.md");
});

it("a relative path that resolves outside the workspace is still refused", () => {
  const ws = workspace();
  const outside = path.join(path.dirname(ws), `issue-body-rel-out-${process.pid}.md`);
  fs.writeFileSync(outside, "token\n");
  process.chdir(ws);
  expect(
    unattendedCreateRefusal(
      { project: "SW", bodyFile: path.join("..", path.basename(outside)) },
      ws,
    ),
  ).toMatch(/inside the workspace/);
  fs.rmSync(outside);
});

// Review: the pre-approved refusal must not tell whether a path out of the workspace exists.
it("an outside path gets the same refusal whether it exists or not, from the root or below it", () => {
  const ws = workspace();
  const there = path.join(path.dirname(ws), `issue-body-rel-there-${process.pid}.md`);
  fs.writeFileSync(there, "token\n");
  const gone = path.join(path.dirname(ws), `issue-body-rel-gone-${process.pid}.md`);
  for (const cwd of [ws, path.join(ws, "werkmeister")]) {
    process.chdir(cwd);
    const up = path.relative(cwd, path.dirname(ws));
    const refuse = (f: string) => {
      const given = path.join(up, path.basename(f));
      const bodyFile = bodyFilePath(given, ws);
      expect(bodyFile).toBe(given);
      return unattendedCreateRefusal({ project: "SW", bodyFile }, ws)?.replace(given, "<arg>");
    };
    expect(refuse(there)).toMatch(/inside the workspace/);
    expect(refuse(there)).toBe(refuse(gone));
  }
  fs.rmSync(there);
});
