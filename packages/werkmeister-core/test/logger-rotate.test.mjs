// SW-1175: the machine log re-checks its cap every capEvery writes, so one long-lived process
// rotates more than once, and a rotation that lost a race to another process keeps that one's .1.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { sandboxHome } from "../dist/config.js";
import { _setLogCapForTest, createLogger, machineLogPath, rotate } from "../dist/logger.js";

// A HOME of its own: this file overwrites the machine log.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "logger-rotate-home-"));
process.env.HOME = home;
delete process.env.WERKMEISTER_CONFIG_FILE;
delete process.env.WERKMEISTER_LOG_LEVEL;
if (!sandboxHome().startsWith(home))
  throw new Error(`sandboxHome ${sandboxHome()} is not under ${home}`);
after(() => fs.rmSync(home, { recursive: true, force: true }));
fs.mkdirSync(sandboxHome(), { recursive: true });

const file = machineLogPath();
const old = file.replace(/\.jsonl$/, ".1.jsonl");
const firstLine = () => fs.readFileSync(old, "utf8").split("\n")[0];

test("one long-lived logger rotates the machine log again and again past the cap", () => {
  _setLogCapForTest(200, 5);
  const log = createLogger({ pid: 1 }, { stderr: false });
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    log.error(`line ${i}`);
    if (fs.existsSync(old)) seen.add(firstLine());
  }
  assert.ok(seen.size >= 2, `.1.jsonl replaced ${seen.size} time(s)`);
});

test("a rotation that lost the race to another process keeps that process's .1", () => {
  _setLogCapForTest(200, 5);
  fs.writeFileSync(file, "x".repeat(300));
  // Another process rotates first: its .1 holds the big file and the live file starts small.
  fs.renameSync(file, old);
  fs.writeFileSync(file, "fresh\n");
  rotate(file);
  assert.equal(fs.statSync(old).size, 300);
  assert.equal(fs.readFileSync(file, "utf8"), "fresh\n");
});

test("rotate on a file that is already gone does not throw", () => {
  fs.rmSync(file, { force: true });
  assert.doesNotThrow(() => rotate(file));
});
