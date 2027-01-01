import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { checkName, oldNameFiles } from "./check-name.mjs";

const check = (text, rel = "apps/cli/src/x.ts") => checkName(rel, text);

test("flags the old name in prose, paths, commands and env names", () => {
  assert.equal(check("Not inside a sandbox workspace").length, 1);
  assert.equal(check("see `.sandbox/notes/`").length, 1);
  assert.equal(check("run `sandbox config`").length, 1);
  assert.equal(check("export SANDBOX_ROOT=x").length, 1);
  assert.equal(check("paths.sandbox_root").length, 1);
});

test("keeps identifiers, the kept names and opted-out lines", () => {
  assert.deepEqual(
    check("throw new SandboxError(msg); withSandboxHome(); __sandboxCreateRequire"),
    [],
  );
  assert.deepEqual(check('import { x } from "werkmeister-core/sandbox";'), []);
  assert.deepEqual(check('"types": "dist/sandbox.d.ts"'), []);
  assert.deepEqual(check("https://github.com/jbbz-sandbox/werkmeister"), []);
  // SW-122: the transition names are gone, so they are flagged like any other old name.
  assert.equal(check("process.env.SANDBOX_FEATURE ?? headers['x-sandbox-feature']").length, 1);
  // SW-1555: the record clone is named after its repo; the old folder name needs the ignore mark.
  assert.equal(check("clones <org>/sandbox-workspace").length, 1);
  assert.deepEqual(check('"sandbox " // name-check: ignore'), []);
});

test("keeps VS Code IDs only in the extension", () => {
  const ids = '"command": "sandbox.refresh", getConfiguration("sandbox")';
  assert.deepEqual(check(ids, "packages/werkmeister-vscode/package.json"), []);
  assert.equal(check(ids).length, 1);
});

test("oldNameFiles includes untracked files and skips gitignored ones", () => {
  const root = mkdtempSync(join(tmpdir(), "check-name-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  writeFileSync(join(root, ".gitignore"), "ign.md\n");
  for (const f of ["tracked.md", "new.md", "ign.md"]) writeFileSync(join(root, f), "sandbox\n");
  execFileSync("git", ["add", "tracked.md"], { cwd: root });
  assert.deepEqual(oldNameFiles(root).sort(), ["new.md", "tracked.md"]);
});

test("SW-1723: recorded eval runs are skipped, the suite's own source is not", () => {
  const root = mkdtempSync(join(tmpdir(), "check-name-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  const suite = "packages/werkmeister-eval";
  const src = `${suite}/src/standards-delivery/run.ts`;
  for (const f of [`${suite}/standards-delivery/results/runs/grid-new-model.json`, src]) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), "sandbox\n");
  }
  assert.deepEqual(oldNameFiles(root), [src]);
});

test("SW-1771: a replayed ticket's text is skipped, nothing else in the suites is", () => {
  const root = mkdtempSync(join(tmpdir(), "check-name-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  const suites = "packages/werkmeister-eval/suites";
  const checked = [`${suites}/replay/a/notes.md`, `${suites}/standard/a/task.yaml`];
  for (const f of [`${suites}/replay/a/task.yaml`, ...checked]) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), "sandbox\n");
  }
  assert.deepEqual(oldNameFiles(root).sort(), checked);
});
