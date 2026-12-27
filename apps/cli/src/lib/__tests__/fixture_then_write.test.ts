/** SW-1247: `--then-write` creates fixture markdown, such as a stage's decisions.md, and nothing outside the fixture. */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterAll, beforeAll, expect, it, vi } from "vitest";

import type { Fixture } from "werkmeister-core/fixture_workspace";

import { parse } from "../../commands/fixture.js";
import { write } from "../fixture_steps.js";

let tmp: string;
beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fixture-write-")));
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

it("--then-write is a step that writes fixture markdown into an existing folder, never out of it (SW-1247)", () => {
  const target = "stages/01_reproduce/output/decisions.md";
  expect(parse(["status", "--then-write", target, "x", "--then", "pr", "gate"]).steps).toEqual([
    ["status"],
    { write: target, text: "x" },
    ["pr", "gate"],
  ]);
  for (const bad of [
    "app/.git/config",
    ".werkmeister/bin/with-temp-home",
    "../x.md",
    "/abs.md",
    "workflow:stages/x.md",
    // A PR file's front matter (worktree:, branch:) would point pr steps out of the fixture.
    "stages/04_propose/output/pr-app.md",
    "stages/04_propose/output/PR-app.md",
    ".werkmeister/notes/pr-app.md",
    ".werkmeister/issue.md",
    "BRIEF.md",
    "stages/01_reproduce/CONTEXT.md",
  ])
    expect(parse(["status", "--then-write", bad, "x"]), bad).toEqual({ bad: "--then-write" });
  expect(parse(["status", "--then-write", "a.md"])).toEqual({ bad: "--then-write" });

  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const workspace = path.join(tmp, "write-fx", "ws");
  const away = path.join(tmp, "write-away");
  fs.mkdirSync(path.join(workspace, "stages", "01_reproduce", "output"), { recursive: true });
  fs.mkdirSync(away);
  fs.symlinkSync(away, path.join(workspace, "out"));
  fs.writeFileSync(path.join(away, "kept.md"), "kept\n");
  fs.symlinkSync(path.join(away, "kept.md"), path.join(workspace, "notes.md"));
  fs.symlinkSync(path.join(away, "gone.md"), path.join(workspace, "dangling.md"));
  const fx = { workspace } as Fixture;
  try {
    expect(write({ write: target, text: "## Q1" }, fx)).toBe(0);
    expect(fs.readFileSync(path.join(workspace, target), "utf8")).toBe("## Q1\n");
    // Overwrites an in-fixture file.
    expect(write({ write: target, text: "## Q2" }, fx)).toBe(0);
    expect(fs.readFileSync(path.join(workspace, target), "utf8")).toBe("## Q2\n");
    // A missing folder is a typo, as a missing file is for --then-append; a symlink never leads out.
    for (const t of ["stages/02_fix/output/x.md", "out/x.md", "notes.md", "dangling.md", "stages"])
      expect(write({ write: t, text: "x" }, fx), t).toBe(2);
    expect(fs.readdirSync(away)).toEqual(["kept.md"]);
    expect(fs.readFileSync(path.join(away, "kept.md"), "utf8")).toBe("kept\n");
  } finally {
    error.mockRestore();
  }
});
