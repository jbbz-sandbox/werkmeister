// SW-1386: load() turns a config.yaml that doesn't parse into {}, so a caller that loads and then
// saves wrote back a file holding only what it set. save() must refuse and leave the file alone.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { load, save } from "../dist/global_config.js";

const dir = fs.mkdtempSync(path.join(os.homedir(), ".werkmeister-unparseable-"));
const file = path.join(dir, "config.yaml");
process.env.WERKMEISTER_CONFIG_FILE = file;
after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("save() refuses to overwrite a config.yaml that doesn't parse, and changes nothing", () => {
  assert.ok(file.startsWith(os.homedir() + path.sep), `${file} is under the test's HOME`);
  const broken = "paths: [unclosed\njira:\n  base_url: https://x.atlassian.net\n  api_token: tok\n";
  fs.writeFileSync(file, broken);
  const cfg = load(); // warns and returns {}: the shape every load-then-save caller sees
  assert.deepEqual(cfg, {});
  assert.throws(
    () => save({ ...cfg, version: 1, paths: { repos_root: "/r" } }),
    // SW-1314: the parser's own message quotes the file, api_token included.
    (e) =>
      /^SandboxError: Could not read config\.yaml, nothing changed: .* \(line 2, column 1\)$/.test(
        String(e),
      ) && !/unclosed|tok\b/.test(e.message),
  );
  assert.equal(fs.readFileSync(file, "utf8"), broken);
  assert.equal(fs.existsSync(path.join(dir, "secrets.env")), false);
});

test("save() refuses when config.yaml exists but can't be read", (t) => {
  fs.rmSync(file, { force: true });
  fs.mkdirSync(file);
  t.after(() => fs.rmSync(file, { recursive: true, force: true }));
  assert.throws(() => save({ version: 1 }), /nothing changed: .*EISDIR/);
  assert.ok(fs.statSync(file).isDirectory());
});

test("save() refuses over a config.yaml whose top level is not a mapping", () => {
  for (const body of ["- paths:\n  - repos_root: /r\n", "oops\n"]) {
    fs.writeFileSync(file, body);
    assert.throws(() => save({ version: 1 }), /nothing changed: its top level is not a mapping/);
    assert.equal(fs.readFileSync(file, "utf8"), body);
  }
});

test("save() still writes when config.yaml is missing, empty or parses", () => {
  fs.writeFileSync(file, "");
  save({ version: 1 });
  fs.rmSync(file, { force: true });
  save({ version: 1, paths: { repos_root: "/r" } });
  assert.equal(load().paths.repos_root, "/r");
  save({ ...load(), paths: { repos_root: "/s" } });
  assert.equal(load().paths.repos_root, "/s");
});
