// start-rest.sh with werkmeister, pgrep and open faked on PATH (SW-1220): rank order, the session cap,
// and `budget fits` deciding when each start goes.
// Run: node --test plugins/werkmeister/skills/next-wave/start-rest.test.mjs

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, test } from "node:test";

const SCRIPT = path.join(import.meta.dirname, "start-rest.sh");
let t, bin, log, live, fitsDir;

function write(p, body, mode) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
  if (mode) fs.chmodSync(p, mode);
}

beforeEach(() => {
  t = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "start-rest-")));
  bin = path.join(t, "bin");
  log = path.join(t, "calls.log");
  live = path.join(t, "live"); // one running session name per line
  fitsDir = path.join(t, "fits"); // <name>: the exit codes `budget fits` gives, one per call
  fs.writeFileSync(live, "");
  fs.writeFileSync(log, "");
  fs.mkdirSync(fitsDir);
  // `budget fits <D> --wait` pops its next exit code; `workspace prompt` prints a start's JSON.
  write(
    path.join(bin, "werkmeister"),
    `#!/bin/bash
echo "werkmeister $*" >>"${log}"
if [ "$1 $2" = "budget fits" ]; then
  f="${fitsDir}/$(basename "$3")"; [ -s "$f" ] || exit 0
  code=$(head -1 "$f"); sed -i.bak 1d "$f"; exit "$code"
fi
[ "$1 $2" = "workspace prompt" ] && echo '{"prompt":"go","model":"opus"}'
exit 0
`,
    0o755,
  );
  write(
    path.join(bin, "pgrep"),
    `#!/bin/bash\ngrep -qx -- "\${3#--remote-control }" "${live}"\n`,
    0o755,
  );
  // A launch: the session's Terminal opens and its claude runs with --remote-control <name>.
  write(
    path.join(bin, "open"),
    `#!/bin/bash\necho "open $*" >>"${log}"\nn=$(basename "\${@: -1}" .command)\necho "$n" >>"${live}"\n`,
    0o755,
  );
});
afterEach(() => fs.rmSync(t, { recursive: true, force: true }));

const ws = (name) => {
  const d = path.join(t, "features", name);
  fs.mkdirSync(path.join(d, ".werkmeister"), { recursive: true });
  return d;
};

/** Runs the script; resolves with its stdout once it exits. *during* runs while it is still going. */
function startRest(args, during) {
  const child = spawn("bash", [SCRIPT, ...args], {
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      WERKMEISTER_LAUNCHER: "terminal",
      NEXT_WAVE_POLL_S: "0.2",
      NEXT_WAVE_CONFIRM_S: "0",
      NEXT_WAVE_SCRATCH: path.join(t, "scratch"),
    },
  });
  let out = "";
  let closed = false;
  child.stdout.on("data", (b) => {
    out += b;
  });
  const done = new Promise((resolve) =>
    child.on("close", (code) => {
      closed = true;
      resolve({ code, out });
    }),
  );
  // *during* sees null once the script has exited, so a wait for its output ends with it.
  const steps = during?.(() => (closed ? null : out));
  return Promise.all([done, steps]).then(([r]) => r);
}

/** Polls *soFar* until it prints *text*; throws once the script exited without it. */
async function until(soFar, text) {
  for (let o = soFar(); !o?.includes(text); o = soFar()) {
    if (o === null) throw new Error(`exited before printing ${text}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const opened = () =>
  fs
    .readFileSync(log, "utf8")
    .split("\n")
    .filter((l) => l.startsWith("open "))
    .map((l) => path.basename(l.split(" ").pop(), ".command"));

test("starts every workspace in the order given, each after its budget fits", async () => {
  const ds = ["sw-3", "sw-1", "sw-2"].map(ws);
  const { code, out } = await startRest(ds);
  assert.equal(code, 0);
  assert.deepEqual(opened(), ["sw-3", "sw-1", "sw-2"]);
  assert.match(out, /started sw-3\nstarted sw-1\nstarted sw-2/);
  const calls = fs.readFileSync(log, "utf8");
  assert.ok(calls.indexOf(`budget fits ${ds[0]} --wait`) < calls.indexOf("open -a Terminal"));
});

test("at the cap nothing starts and it says what it waits for, once; it starts when a session ends", async () => {
  const [a, b, c] = ["sw-1", "sw-2", "sw-3"].map(ws);
  fs.writeFileSync(live, "sw-1\nsw-2\n"); // the first two, started by hand, count toward the cap
  let seenOpen;
  const { code, out } = await startRest(["--cap", "2", a, b, "--", c], async (soFar) => {
    await until(soFar, "waiting:");
    await new Promise((r) => setTimeout(r, 500)); // two more polls at the cap
    seenOpen = opened();
    fs.writeFileSync(live, "sw-2\n"); // sw-1's session ends
  });
  assert.equal(code, 0);
  assert.deepEqual(seenOpen, []);
  assert.equal(out.match(/waiting: 2 wave sessions running \(cap 2\), next is sw-3/g).length, 1);
  assert.deepEqual(opened(), ["sw-3"]);
  assert.doesNotMatch(fs.readFileSync(log, "utf8"), /budget fits .*sw-[12] /);
});

test("a workspace that never fits is skipped; the next one still starts", async () => {
  const [a, b] = ["sw-1", "sw-2"].map(ws);
  fs.writeFileSync(path.join(fitsDir, "sw-1"), "1\n");
  const { out } = await startRest([a, b]);
  assert.match(out, /skipped sw-1: it never fits/);
  assert.deepEqual(opened(), ["sw-2"]);
});

test("the interactive decisions file is appended to the start prompt", async () => {
  const d = ws("sw-1");
  fs.writeFileSync(path.join(d, ".werkmeister/next-wave-decisions.txt"), "Decisions to ask: (1) x");
  await startRest([d]);
  assert.equal(
    fs.readFileSync(path.join(t, "scratch/sw-1.prompt"), "utf8"),
    "go\n\nDecisions to ask: (1) x\n",
  );
});

// SW-1313: the first two starts go through the script too, without the budget check.
test("--no-fits starts each in order with no budget fits call", async () => {
  const ds = ["sw-2", "sw-1"].map(ws);
  fs.writeFileSync(path.join(fitsDir, "sw-2"), "1\n"); // would be skipped if fits were asked
  const { code, out } = await startRest(["--no-fits", ...ds]);
  assert.equal(code, 0);
  assert.deepEqual(opened(), ["sw-2", "sw-1"]);
  assert.match(out, /started sw-2\nstarted sw-1/);
  assert.doesNotMatch(fs.readFileSync(log, "utf8"), /budget fits/);
});
