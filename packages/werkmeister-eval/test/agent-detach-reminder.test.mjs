// SW-1740: the stand-in drops --detach, so the CLI's reminder to add it would be false in an eval run.
// Run: pnpm run build && node --test test/agent-detach-reminder.test.mjs
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

import { standIn } from "../dist/agent/fixture.js";

test("the werkmeister stand-in switches the --detach reminder off (SW-1740)", async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agent-reminder-")));
  try {
    const cli = '#!/bin/sh\necho "$* reminder-off=$WERKMEISTER_NO_DETACH_REMINDER"\n';
    fs.writeFileSync(path.join(tmp, "werkmeister"), cli, { mode: 0o755 });
    const file = path.join(tmp, "stand-in");
    const text = standIn({ root: tmp }, tmp, path.join(tmp, "calls"), {});
    fs.writeFileSync(file, text, { mode: 0o755 });
    const args = ["pr", "gate", "--tests", "--detach"];
    const { stdout } = await promisify(execFile)(file, args, { cwd: tmp, timeout: 20_000 });
    assert.equal(stdout, "pr gate --tests reminder-off=1\n");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
