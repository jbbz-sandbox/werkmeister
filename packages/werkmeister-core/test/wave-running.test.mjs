// SW-1293: a recorded wave relaxes `issue start`'s CLI check only while it runs, i.e. while a
// `focus` workspace is still open (check-in's wave-end rule), not until the next --pull.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "wave-running-"));
const root = path.join(home, "features");
process.env.HOME = home;
process.env.WERKMEISTER_CONFIG_FILE = path.join(home, ".werkmeister", "config.yaml");
process.env.WERKMEISTER_WORKSPACES_ROOT = root;

const { waveRunning } = await import("../dist/check_in.js");

/** A workspace with *labels* and, when *status* is set, one PR file in that state. */
function workspace(name, labels, status) {
  const dir = path.join(root, name);
  fs.mkdirSync(path.join(dir, ".werkmeister"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".werkmeister", "workspace.yml"),
    `labels: [${labels.join(", ")}]\n`,
  );
  const out = path.join(dir, "stages", "04_propose", "output");
  fs.mkdirSync(out, { recursive: true });
  if (status)
    fs.writeFileSync(
      path.join(out, "pr-app.md"),
      `---\nrepo: o/app\nbranch: me/${name}\nbase: main\nstatus: ${status}\nurl: https://x/pr/1\n---\n# x\n`,
    );
}

test("the wave runs while a focus workspace is open, and ends once all have merged", async (t) => {
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  workspace("a-single", [], null); // a single ticket between waves never keeps a wave open
  workspace("b-merged", ["focus"], "merged");
  workspace("c-working", ["focus"], null);
  assert.equal(await waveRunning(), true);
  fs.rmSync(path.join(root, "c-working"), { recursive: true });
  assert.equal(await waveRunning(), false);
});
