// start-rest.sh with werkmeister and open faked on PATH (SW-1220): rank order, the session cap,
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

/** What the faked `budget status --json` gives as the machine's session limit. */
const sessionLimit = (limit) =>
  fs.writeFileSync(path.join(t, "status.json"), JSON.stringify({ sessions: { live: 0, limit } }));

beforeEach(() => {
  t = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "start-rest-")));
  bin = path.join(t, "bin");
  log = path.join(t, "calls.log");
  live = path.join(t, "live"); // one running session name per line
  fitsDir = path.join(t, "fits"); // <name>: the exit codes `budget fits` gives, one per call
  fs.writeFileSync(live, "");
  fs.writeFileSync(log, "");
  fs.mkdirSync(fitsDir);
  sessionLimit(4); // what `budget status` answers with no budget.sessions set
  // `budget fits <D> --wait` pops its next exit code; `workspace prompt` prints a start's JSON.
  write(
    path.join(bin, "werkmeister"),
    `#!/bin/bash
echo "werkmeister $*" >>"${log}"
if [ "$1 $2" = "budget fits" ]; then
  if [ -e "${t}/old-cli" ]; then case "$*" in *--sessions*) exit 1 ;; esac
  elif [ "$3" = --help ]; then echo "  --sessions <n>  Check against this many sessions"; fi
  f="${fitsDir}/$(basename "$3")"; [ -s "$f" ] || exit 0
  code=$(head -1 "$f"); sed -i.bak 1d "$f"; exit "$code"
fi
[ "$1 $2" = "budget status" ] && cat "${t}/status.json" 2>/dev/null
[ "$1 $2" = "workspace prompt" ] && echo '{"prompt":"go","model":"opus"}'
# A launched session (the live file), or a hook record whose pid still runs (SW-1369).
if [ "$1 $2" = "internal session-live" ]; then
  n=$(basename "$3")
  grep -qx -- "$n" "${live}" && {
    grep -qx -- "$n" "${t}/at-prompt" 2>/dev/null && echo "a harness process in the workspace" || echo "session s1 (pid 1)"
    grep -qx -- "$n" "${t}/ended" 2>/dev/null && echo "wave-ended merged"
    grep -qx -- "$n" "${t}/prs-open" 2>/dev/null && echo "prs-open"
    exit 0
  }
  for p in $(cat "$3"/.werkmeister/sessions/*.json 2>/dev/null | grep -o '"pid":[0-9]*' | cut -d: -f2); do
    kill -0 "$p" 2>/dev/null && { echo "session s1 (pid $p)"; exit 0; }
  done
  exit 3
fi
exit 0
`,
    0o755,
  );
  write(path.join(bin, "uname"), "#!/bin/bash\necho Darwin\n", 0o755);
  // A launch: the session's Terminal opens and its claude runs in the workspace.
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
function startRest(args, during, env = {}) {
  const child = spawn("bash", [SCRIPT, ...args], {
    timeout: 30_000, // a script stuck at the cap fails its test instead of hanging the run
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      WERKMEISTER_LAUNCHER: "terminal",
      NEXT_WAVE_POLL_S: "0.2",
      NEXT_WAVE_CONFIRM_S: "0",
      NEXT_WAVE_SCRATCH: path.join(t, "scratch"),
      ...env,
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

// SW-1485: with no --cap the cap is the machine's budget.sessions.
for (const [what, limit] of [
  ["budget.sessions: 3", 3],
  ["budget.sessions unset", 4],
])
  test(`with no --cap and ${what} it waits at ${limit}`, async () => {
    sessionLimit(limit);
    const running = Array.from({ length: limit }, (_, i) => `sw-${i + 1}`);
    const next = ws("sw-9");
    fs.writeFileSync(live, `${running.join("\n")}\n`);
    let seenOpen;
    const { code, out } = await startRest([...running.map(ws), "--", next], async (soFar) => {
      await until(soFar, "waiting:");
      seenOpen = opened();
      fs.writeFileSync(live, `${running.slice(1).join("\n")}\n`);
    });
    assert.equal(code, 0);
    assert.deepEqual(seenOpen, []);
    assert.match(
      out,
      new RegExp(`^waiting: ${limit} wave sessions running \\(cap ${limit}\\), next is sw-9$`, "m"),
    );
    assert.deepEqual(opened(), ["sw-9"]);
    // budget fits reads the setting itself.
    assert.doesNotMatch(fs.readFileSync(log, "utf8"), /--sessions/);
  });

test("--cap replaces budget.sessions for the run, in budget fits too", async () => {
  sessionLimit(3);
  const [a, b, c, d] = ["sw-1", "sw-2", "sw-3", "sw-4"].map(ws);
  fs.writeFileSync(live, "sw-1\nsw-2\nsw-3\n");
  const { out } = await startRest(["--cap", "5", a, b, c, "--", d]);
  assert.doesNotMatch(out, /waiting:/);
  assert.deepEqual(opened(), ["sw-4"]);
  assert.ok(fs.readFileSync(log, "utf8").includes(`budget fits ${d} --wait --sessions 5\n`));
});

test("--cap with a werkmeister whose budget fits has no --sessions still caps the wave and starts", async () => {
  fs.writeFileSync(path.join(t, "old-cli"), "");
  const [a, b] = ["sw-1", "sw-2"].map(ws);
  fs.writeFileSync(live, "sw-1\n");
  const { out } = await startRest(["--cap", "1", a, "--", b], async (soFar) => {
    await until(soFar, "waiting: 1 wave sessions running (cap 1)");
    fs.writeFileSync(live, "");
  });
  assert.doesNotMatch(out, /skipped/);
  assert.deepEqual(opened(), ["sw-2"]);
});

for (const [what, limit, flags] of [
  ["budget.sessions: 0", 0, []],
  ["--cap 0", 3, ["--cap", "0"]],
])
  test(`${what} is no cap`, async () => {
    sessionLimit(limit);
    const running = ["sw-1", "sw-2", "sw-3", "sw-4", "sw-5"]; // past the default cap
    fs.writeFileSync(live, `${running.join("\n")}\n`);
    const { out } = await startRest([...flags, ...running.map(ws), "--", ws("sw-6")]);
    assert.doesNotMatch(out, /waiting:/);
    assert.deepEqual(opened(), ["sw-6"]);
    assert.equal(fs.readFileSync(log, "utf8").includes("--wait --sessions 0\n"), !!flags.length);
  });

test("a werkmeister whose budget status has no session limit: it says so and uses 4", async () => {
  fs.writeFileSync(path.join(t, "status.json"), JSON.stringify({ budget: {} }));
  const names = ["sw-1", "sw-2", "sw-3", "sw-4"];
  fs.writeFileSync(live, `${names.join("\n")}\n`);
  const { out } = await startRest([...names.map(ws), "--", ws("sw-5")], async (soFar) => {
    await until(soFar, "waiting:");
    fs.writeFileSync(live, "sw-1\n");
  });
  assert.match(out, /^can't read budget\.sessions .*using a cap of 4$/m);
  assert.match(out, /^waiting: 4 wave sessions running \(cap 4\), next is sw-5$/m);
  assert.deepEqual(opened(), ["sw-5"]);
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

// SW-1369: a session opened without --remote-control (the VS Code route, a person's `claude`) was invisible
// to the old pgrep check; it must still stop a second launch and count toward the cap.
/** A live session in *d* without --remote-control: its hook record, holding a live pid. */
function liveWithoutRc(d) {
  // Plain sleep: macOS kills a copied system binary (exit 137), and the faked check reads only the pid.
  const p = spawn("sleep", ["300"], { cwd: d, stdio: "ignore" });
  const at = new Date().toISOString();
  write(
    path.join(d, ".werkmeister", "sessions", "s1.json"),
    JSON.stringify({ status: "busy", at, last: at, pid: p.pid }),
  );
  return p;
}

test("a workspace with a live session lacking --remote-control is not launched again", async () => {
  const [a, b] = ["sw-1", "sw-2"].map(ws);
  const holder = liveWithoutRc(a);
  try {
    const { out } = await startRest(["--cap", "4", a, b]);
    assert.deepEqual(opened(), ["sw-2"]);
    assert.match(out, /skipped sw-1: it already has a live session/);
  } finally {
    holder.kill();
  }
});

test("a live session lacking --remote-control counts toward the cap", async () => {
  const [a, b] = ["sw-1", "sw-2"].map(ws);
  const holder = liveWithoutRc(a);
  try {
    let seenOpen;
    const { out } = await startRest(["--cap", "1", a, "--", b], async (soFar) => {
      await until(soFar, "waiting:");
      seenOpen = opened();
      holder.kill(); // sw-1's session ends
    });
    assert.deepEqual(seenOpen, [], "sw-1's session fills the cap of 1");
    assert.match(out, /waiting: 1 wave sessions running \(cap 1\), next is sw-2/);
    assert.deepEqual(opened(), ["sw-2"]);
  } finally {
    holder.kill();
  }
});

// SW-1313: the first two starts go through the script too, without the budget check.
// SW-1369 review: an older global werkmeister has no session-live and exits 1; read as "free", every
// workspace would launch again and the cap would never hold.
test("a werkmeister without session-live stops the script before any launch", async () => {
  const [a] = ["sw-1"].map(ws);
  write(
    path.join(bin, "werkmeister"),
    `#!/bin/bash\necho "werkmeister $*" >>"${log}"\nexit 1\n`,
    0o755,
  );
  const { code, out } = await startRest(["--no-fits", a]);
  assert.equal(code, 2);
  assert.match(out, /stopped: `werkmeister internal session-live` is missing or failing/);
  assert.deepEqual(opened(), []);
});

test("--no-fits starts each in order with no budget fits call", async () => {
  const ds = ["sw-2", "sw-1"].map(ws);
  fs.writeFileSync(path.join(fitsDir, "sw-2"), "1\n"); // would be skipped if fits were asked
  const { code, out } = await startRest(["--no-fits", ...ds]);
  assert.equal(code, 0);
  assert.deepEqual(opened(), ["sw-2", "sw-1"]);
  assert.match(out, /started sw-2\nstarted sw-1/);
  assert.doesNotMatch(fs.readFileSync(log, "utf8"), /budget fits/);
});

// SW-1580: a Linux host has no macOS `open`; each session runs in a detached tmux session named after its workspace.
/** Linux as the script sees it: uname says so, `open` is not found (127), and tmux and claude are fakes; tmux runs its command. */
function linuxHost() {
  write(path.join(bin, "uname"), "#!/bin/bash\necho Linux\n", 0o755);
  write(path.join(bin, "open"), `#!/bin/bash\necho "open $*" >>"${log}"\nexit 127\n`, 0o755);
  write(
    path.join(bin, "tmux"),
    `#!/bin/bash
echo "tmux $*" >>"${log}"
while [ "$1" != bash ]; do [ "$1" = -s ] && echo "$2" >>"${live}"; shift; done
exec "$@"
`,
    0o755,
  );
  write(
    path.join(bin, "claude"),
    `#!/bin/bash\necho "claude in $PWD: $* [\${CLAUDECODE-unset} \${CLAUDE_CODE_PLUGIN_DIRS-unset}]" >>"${log}"\n`,
    0o755,
  );
}

test("on Linux each session starts in tmux with Remote Control on, and the line says how to attach", async () => {
  linuxHost();
  const ds = ["sw-2", "sw-1"].map(ws);
  // The launching Claude session's own variables must not reach the new one; HOME has no profile of the person's.
  const env = {
    CLAUDECODE: "1",
    CLAUDE_CODE_PLUGIN_DIRS: "/p",
    HOME: t,
    WERKMEISTER_LAUNCHER: "vscode",
  };
  const { code, out } = await startRest(["--no-fits", ...ds], undefined, env);
  assert.equal(code, 0);
  assert.deepEqual(opened(), [], "no macOS open");
  assert.deepEqual(
    fs
      .readFileSync(log, "utf8")
      .split("\n")
      .filter((l) => l.startsWith("claude ")),
    ds.map(
      (d) => `claude in ${d}: go --remote-control ${path.basename(d)} --model opus [unset /p]`,
    ),
  );
  assert.match(out, /^started sw-2\b.*tmux attach -t '=sw-2'$/m);
  assert.match(out, /^started sw-1\b.*tmux attach -t '=sw-1'$/m);
});

test("on Linux without tmux nothing starts, and it says to install tmux", async () => {
  linuxHost();
  fs.rmSync(path.join(bin, "tmux"));
  // A PATH with no tmux of the host's: only the fakes and what the script needs.
  for (const c of ["bash", "mkdir", "node"])
    fs.symlinkSync(c === "node" ? process.execPath : `/bin/${c}`, path.join(bin, c));
  const { code, out } = await startRest(["--no-fits", ws("sw-1")], undefined, { PATH: bin });
  assert.equal(code, 2);
  assert.match(out, /^stopped: tmux is not installed; install it/m);
  assert.doesNotMatch(fs.readFileSync(log, "utf8"), /workspace prompt/);
});

// The trust prompt comes before any hook runs, so session-live sees only the process, never a session id.
test("a session waiting at the trust prompt is not started: the line says it needs a person", async () => {
  const [a, b] = ["sw-1", "sw-2"].map(ws);
  fs.writeFileSync(path.join(t, "at-prompt"), "sw-1\n");
  const { code, out } = await startRest(["--no-fits", a, b]);
  assert.equal(code, 0);
  assert.doesNotMatch(out, /started sw-1/);
  assert.match(out, /^needs a person sw-1: .*trust/m);
  assert.match(out, /^started sw-2$/m);
});

// SW-1623: a merged workspace's session stays open until the release, which waits for the whole wave, so
// counting it toward the cap left the queued workspaces waiting for slots that never came.
const ended = (...names) =>
  fs.writeFileSync(path.join(t, "ended"), names.map((n) => `${n}\n`).join(""));

test("a merged workspace's session uses no slot: the next queued workspace starts", async () => {
  const [a, b, c, d, e] = ["sw-1", "sw-2", "sw-3", "sw-4", "sw-5"].map(ws);
  fs.writeFileSync(live, "sw-1\nsw-2\nsw-3\nsw-4\n");
  ended("sw-2");
  const { code, out } = await startRest(["--cap", "4", a, b, c, d, "--", e]);
  assert.equal(code, 0);
  assert.deepEqual(opened(), ["sw-5"]);
  assert.doesNotMatch(out, /waiting:/);
});

test("a session whose PRs merge during the wait frees its slot; the line counts the merged ones left out", async () => {
  const [a, b, c, d, e, f] = ["sw-1", "sw-2", "sw-3", "sw-4", "sw-5", "sw-6"].map(ws);
  fs.writeFileSync(live, "sw-1\nsw-2\nsw-3\nsw-4\nsw-5\n");
  ended("sw-1", "sw-2");
  let seenOpen;
  const { code, out } = await startRest(["--cap", "3", a, b, c, d, e, "--", f], async (soFar) => {
    await until(soFar, "waiting:");
    await new Promise((r) => setTimeout(r, 500)); // two more polls at the cap
    seenOpen = opened();
    ended("sw-1", "sw-2", "sw-3"); // sw-3's last PR merges; its session stays open
  });
  assert.equal(code, 0);
  assert.deepEqual(seenOpen, []);
  assert.match(
    out,
    /^waiting: 3 wave sessions running \(cap 3, 2 merged not counted\), next is sw-6$/m,
  );
  assert.deepEqual(opened(), ["sw-6"]);
});

// SW-1651: once every PR is open the run is finished and its session only waits for review, so it uses no slot either.
const prsOpen = (...names) =>
  fs.writeFileSync(path.join(t, "prs-open"), names.map((n) => `${n}\n`).join(""));

test("at the cap, a session whose PRs are open uses no slot: the next queued workspace starts, after budget fits", async () => {
  const [a, b, c, d, e] = ["sw-1", "sw-2", "sw-3", "sw-4", "sw-5"].map(ws);
  fs.writeFileSync(live, "sw-1\nsw-2\nsw-3\nsw-4\n");
  prsOpen("sw-2");
  const { code, out } = await startRest(["--cap", "4", a, b, c, d, "--", e]);
  assert.equal(code, 0);
  assert.deepEqual(opened(), ["sw-5"]);
  assert.doesNotMatch(out, /waiting:/);
  const calls = fs.readFileSync(log, "utf8");
  assert.ok(calls.includes(`budget fits ${e} --wait`), "a freed slot still prices the start");
  assert.ok(calls.indexOf(`budget fits ${e} --wait`) < calls.indexOf("open -a Terminal"));
});

// session-live prints no slot line for a draft PR, a PR closed unmerged or one still to open (session_live.test.ts).
test("sessions with no slot line fill the cap; a PR that opens during the wait frees a slot on a later poll", async () => {
  const [a, b, c, d, e, f, g] = ["sw-1", "sw-2", "sw-3", "sw-4", "sw-5", "sw-6", "sw-7"].map(ws);
  fs.writeFileSync(live, "sw-1\nsw-2\nsw-3\nsw-4\nsw-5\nsw-6\n");
  ended("sw-5");
  prsOpen("sw-6");
  let seenOpen;
  const { code, out } = await startRest(
    ["--cap", "4", a, b, c, d, e, f, "--", g],
    async (soFar) => {
      await until(soFar, "waiting:");
      await new Promise((r) => setTimeout(r, 500)); // two more polls at the cap
      seenOpen = opened();
      prsOpen("sw-6", "sw-1"); // sw-1's PR opens; its session stays
    },
  );
  assert.equal(code, 0);
  assert.deepEqual(seenOpen, []);
  assert.match(
    out,
    /^waiting: 4 wave sessions running \(cap 4, 1 with open PRs and 1 merged not counted\), next is sw-7$/m,
  );
  assert.deepEqual(opened(), ["sw-7"]);
});

test("a workspace with open PRs and a live session is never launched a second time", async () => {
  const [a, b] = ["sw-1", "sw-2"].map(ws);
  fs.writeFileSync(live, "sw-1\n");
  prsOpen("sw-1");
  const { out } = await startRest(["--cap", "1", a, b]);
  assert.match(out, /^skipped sw-1: it already has a live session$/m);
  assert.deepEqual(opened(), ["sw-2"]);
});

test("a merged workspace with a live session is never launched a second time", async () => {
  const [a, b] = ["sw-1", "sw-2"].map(ws);
  fs.writeFileSync(live, "sw-1\n");
  ended("sw-1");
  const { out } = await startRest(["--cap", "1", a, b]);
  assert.match(out, /^skipped sw-1: it already has a live session$/m);
  assert.deepEqual(opened(), ["sw-2"]);
});
