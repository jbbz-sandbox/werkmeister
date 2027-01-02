// SW-1785: tsc's incremental build neither deletes a removed source's output nor re-emits a deleted dist file.
// Runs this package's own `build` script on a two-file copy, so the real dist/ other tests load is never touched.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const exec = promisify(execFile);
const CORE = path.join(import.meta.dirname, "..");

async function withBuiltCopy(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "core-build-"));
  try {
    for (const f of fs.readdirSync(CORE))
      if (/^(package\.json|tsconfig\.json|[\w-]+\.mjs)$/.test(f))
        fs.copyFileSync(path.join(CORE, f), path.join(dir, f));
    fs.symlinkSync(path.join(CORE, "node_modules"), path.join(dir, "node_modules"));
    fs.mkdirSync(path.join(dir, "src", "sub"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src", "kept.ts"), "export const kept = 1;\n");
    fs.writeFileSync(path.join(dir, "src", "sub", "gone.ts"), "export const gone = 1;\n");
    const script = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).scripts
      .build;
    const PATH = [
      path.join(CORE, "node_modules", ".bin"),
      path.dirname(process.execPath),
      "/usr/bin",
      "/bin",
    ].join(path.delimiter);
    const build = () =>
      exec("sh", ["-c", script], { cwd: dir, env: { PATH, HOME: dir }, timeout: 60_000 });
    const outputs = () =>
      fs
        .readdirSync(path.join(dir, "dist"), { recursive: true })
        .filter((f) => /\.(js|js\.map|d\.ts)$/.test(f))
        .sort();
    await build();
    assert.deepEqual(outputs(), [...KEPT, ...GONE]);
    await fn({ dir, build, outputs });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const KEPT = ["kept.d.ts", "kept.js", "kept.js.map"];
const GONE = ["sub/gone.d.ts", "sub/gone.js", "sub/gone.js.map"];

test("a build after a source is deleted leaves none of its output in dist", () =>
  withBuiltCopy(async ({ dir, build, outputs }) => {
    fs.rmSync(path.join(dir, "src", "sub", "gone.ts"));
    await build();
    assert.deepEqual(outputs(), KEPT);
  }));

test("a build after a dist file is deleted makes it again", () =>
  withBuiltCopy(async ({ dir, build, outputs }) => {
    for (const f of KEPT) {
      fs.rmSync(path.join(dir, "dist", f));
      await build();
      assert.deepEqual(outputs(), [...KEPT, ...GONE], `after deleting ${f}`);
    }
  }));

test("a deleted dist file is made again even when the build-info is unreadable", () =>
  withBuiltCopy(async ({ dir, build, outputs }) => {
    fs.rmSync(path.join(dir, "dist", "kept.js"));
    fs.writeFileSync(path.join(dir, "dist", "tsconfig.tsbuildinfo"), "{");
    await build();
    assert.deepEqual(outputs(), [...KEPT, ...GONE]);
  }));

test("a build with nothing deleted re-emits nothing and leaves other dist files alone", () =>
  withBuiltCopy(async ({ dir, build }) => {
    const kept = path.join(dir, "dist", "kept.js");
    const other = path.join(dir, "dist", "other.json");
    fs.writeFileSync(other, "{}");
    fs.writeFileSync(path.join(dir, "src", "types.d.ts"), "export type T = 1;\n");
    await build();
    const before = fs.statSync(kept).mtimeMs;
    await build();
    assert.equal(fs.statSync(kept).mtimeMs, before);
    assert.ok(fs.existsSync(other));
  }));

test("a build after a source is added emits only that source", () =>
  withBuiltCopy(async ({ dir, build, outputs }) => {
    const kept = path.join(dir, "dist", "kept.js");
    const before = fs.statSync(kept).mtimeMs;
    fs.writeFileSync(path.join(dir, "src", "added.ts"), "export const added = 1;\n");
    await build();
    assert.ok(outputs().includes("added.js"));
    assert.equal(fs.statSync(kept).mtimeMs, before);

    fs.writeFileSync(path.join(dir, "src", "added2.ts"), "export const added2 = 1;\n");
    fs.rmSync(kept);
    await build();
    assert.ok(outputs().includes("added2.js"));
    assert.ok(outputs().includes("kept.js"), "a new source beside it must not hide a deleted one");
  }));

// On a case-insensitive disk tsc sees no change in a case-only rename, so the prune must not take it for a new source.
test("a source the build-info lists in another letter case is not new", () =>
  withBuiltCopy(async ({ dir, build }) => {
    const info = path.join(dir, "dist", "tsconfig.tsbuildinfo");
    const listed = fs.readFileSync(info, "utf8");
    assert.ok(listed.includes('"../src/kept.ts"'));
    fs.writeFileSync(info, listed.replace('"../src/kept.ts"', '"../src/Kept.ts"'));
    fs.rmSync(path.join(dir, "dist", "kept.js"));
    const other = path.join(dir, "dist", "sub", "gone.js");
    const before = fs.statSync(other).mtimeMs;
    await build();
    assert.notEqual(fs.statSync(other).mtimeMs, before, "everything is compiled again");
  }));

test("a build that finds no sources fails and deletes nothing", () =>
  withBuiltCopy(async ({ dir, build, outputs }) => {
    fs.rmSync(path.join(dir, "src"), { recursive: true });
    await assert.rejects(build(), /ENOENT/);
    assert.deepEqual(outputs(), [...KEPT, ...GONE]);
    fs.mkdirSync(path.join(dir, "src"));
    await assert.rejects(build(), /no \.ts sources/);
    assert.deepEqual(outputs(), [...KEPT, ...GONE]);
  }));
