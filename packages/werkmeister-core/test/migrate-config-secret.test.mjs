// SW-1722: `machine migrate` reads the pre-rename config.yaml, which may hold a secret. The YAML parser's
// error and its warnings quote the file, so none of its text may reach stdout or stderr.
// In a child process: the parser's warning goes straight to stderr through process.emitWarning.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, test } from "node:test";

const MIGRATE = new URL("../dist/migrate.js", import.meta.url).href;
const TOKEN = "made-up-token-1722";
let home;

// Prints each step or the error as the CLI does, then PATHS=<json>: every path migrate read or wrote.
const CHILD = `
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const { migrate } = await import(${JSON.stringify(MIGRATE)});
const paths = new Set();
for (const name of ["readFileSync", "writeFileSync", "renameSync", "mkdirSync", "readdirSync"]) {
  const real = fs[name];
  fs[name] = (...a) => {
    paths.add(String(a[0]));
    if (name === "renameSync") paths.add(String(a[1]));
    return real(...a);
  };
}
syncBuiltinESMExports();
try {
  const steps = await migrate({ running: async () => [], prWatch: { platform: "linux", runner: () => [0, ""] }, pluginSkillsDir: null });
  for (const s of steps) console.log(s.label + ": " + s.detail);
} catch (e) {
  console.log("Error: " + e.message);
}
fs.writeSync(1, "PATHS=" + JSON.stringify([...paths]) + "\\n");
`;

/** Runs migrate with *body* as ~/.sandbox/config.yaml; returns its output and the paths it touched. */
async function migrateWith(body) {
  const file = path.join(home, ".sandbox", "config.yaml");
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, body);
  const env = { PATH: path.join(home, "no-tools"), HOME: home, TMPDIR: home };
  const { stdout, stderr } = await new Promise((resolve, reject) =>
    execFile(
      process.execPath,
      ["--input-type=module", "-e", CHILD],
      { cwd: home, env, timeout: 30_000 },
      (err, stdout, stderr) => (err ? reject(err) : resolve({ stdout, stderr })),
    ),
  );
  const [out, paths] = stdout.split("PATHS=");
  return { file, out: out + stderr, paths: JSON.parse(paths) };
}

const assertUnderHome = (paths) => {
  assert.ok(paths.length > 0, "no path was recorded");
  for (const p of paths) assert.ok(p === home || p.startsWith(home + path.sep), `${p} is outside`);
};

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "migrate-secret-")));
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

test("a pre-rename config.yaml that doesn't parse is named, and none of its text is printed", async () => {
  const r = await migrateWith(`jira:\n  api_token: ${TOKEN}: x\n`);
  assert.ok(r.out.includes(`${r.file} is not valid YAML (line 2, column `), r.out);
  assert.doesNotMatch(r.out, /made-up|api_token/);
  assert.ok(fs.existsSync(r.file), "nothing was moved");
  assertUnderHome(r.paths);
});

test("a pre-rename value that starts with ! migrates without its text being printed", async () => {
  const r = await migrateWith(`jira:\n  api_token: !${TOKEN} x\n`);
  assert.match(r.out, /^tool home: moved /m);
  assert.doesNotMatch(r.out, /made-up|api_token/);
  assertUnderHome(r.paths);
});
