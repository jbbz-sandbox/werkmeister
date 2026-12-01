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

// SW-1335: another process (the daemon, say) rotates and logs a line in the middle of this rotation:
// after its first stat (the lock's re-stat must see the new small file) or at its rename (the lock
// must keep the other one out). Either way the older log has to end up in .1.
for (const [method, otherAfterReal, where] of [
  ["statSync", true, "between this rotation's stat and its lock"],
  ["renameSync", false, "between this rotation's re-stat and its rename"],
]) {
  test(`a second rotation landing ${where} keeps the older log in .1`, async () => {
    _setLogCapForTest(200, 5);
    fs.rmSync(old, { force: true });
    const big = "old\n".repeat(100);
    fs.writeFileSync(file, big);
    const fsc = (await import("node:fs")).default;
    const { syncBuiltinESMExports } = await import("node:module");
    const real = fsc[method];
    const other = () => {
      rotate(file);
      fsc.appendFileSync(file, "fresh\n");
    };
    let armed = true;
    fsc[method] = function (p, ...rest) {
      const fire = armed && p === file;
      if (fire) armed = false;
      if (fire && !otherAfterReal) other();
      const out = real.call(this, p, ...rest);
      if (fire && otherAfterReal) other();
      return out;
    };
    syncBuiltinESMExports();
    try {
      rotate(file);
    } finally {
      fsc[method] = real;
      syncBuiltinESMExports();
    }
    assert.equal(armed, false, "the racing rotation ran");
    assert.ok(fs.readFileSync(old, "utf8").startsWith(big), "the older log survives in .1");
    assert.ok(!fs.existsSync(path.join(sandboxHome(), "locks", "machine-log.lock")), "lock freed");
  });
}
