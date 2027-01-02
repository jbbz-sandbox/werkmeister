// SW-1763: the daemon's list of wave sessions waiting to start. `open`, `tmux`, `pgrep` and `lsof` are stubs on a
// stub-only PATH, so nothing opens; a live session is a stand-in process named claude. The clock is startsPass's `now`.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import * as path from "node:path";
import { after, before, test } from "node:test";
import { withSandboxHome } from "./fixtures.mjs";

const { sessionsFull } = await import("../dist/budget_status.js");
const { addStarts, clearStarts, pauseStarts, removeStart, sessionStarts, startsPass } =
  await import("../dist/session_starts.js");
const { startingPath, startsPath } = await import("../dist/scheduler_state.js");

// With the machine's token exported, a run outside with-temp-home would change the real daemon's list.
process.env.WERKMEISTER_MCP_TOKEN = "";
process.env.WERKMEISTER_HOST = "http://127.0.0.1:65535";

const T0 = 1_800_000_000_000;
const S = 1000;
const MIN = 60 * S;
const READ_DECISIONS =
  "Read `.werkmeister/next-wave-decisions.txt` before you start, and ask the person about each decision in it.";
// Loading dist alone took 25 s on a slow disk; only a hang takes longer than this.
const RUN = { encoding: "utf8", timeout: 60_000 };
const PS = execFileSync("sh", ["-c", "command -v ps"], RUN).trim();
const MODULE = JSON.stringify(path.resolve(import.meta.dirname, "../dist/session_starts.js"));
/** Run *code* in a process of its own, with the list's functions as `m`. */
const elsewhere = (code) =>
  execFileSync(
    process.execPath,
    ["--input-type=module", "-e", `const m = await import(${MODULE}); ${code}`],
    RUN,
  );

let claude;
before(async () => {
  claude = spawn(
    process.execPath,
    ["-e", 'process.title = "claude"; console.log("named"); setTimeout(() => {}, 300_000)'],
    { argv0: "claude", cwd: "/", stdio: ["ignore", "pipe", "inherit"] },
  );
  await new Promise((resolve, reject) => {
    claude.stdout.once("data", resolve);
    claude.once("exit", (code) => reject(new Error(`the stand-in claude exited (${code})`)));
  });
});
after(() => claude.kill());

/** A temp HOME with stubs: `w.ws(name)` makes a workspace, `w.opened()` lists what was opened, in order. */
function wave(fn, { sessions = 2, budget = "" } = {}) {
  return withSandboxHome(
    async (home) => {
      // childEnv puts this folder first on PATH, before a real ps or lsof in /usr/bin.
      const bin = path.join(process.env.HOME, ".local", "bin");
      const log = path.join(home, "opened.log");
      const procs = path.join(home, "procs");
      const cwds = path.join(home, "cwds");
      fs.mkdirSync(bin, { recursive: true });
      for (const f of [log, procs, cwds]) fs.writeFileSync(f, "");
      const stub = (name, body) =>
        fs.writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
      stub("open", `echo "open $*" >>"${log}"`);
      stub("tmux", `[ "$1" = -V ] || echo "tmux $4" >>"${log}"`);
      stub("pgrep", "exit 1");
      stub("docker", "exit 0");
      stub("ps", `if [ "$1" = -axo ]; then echo "$(<"${procs}")"; else exec ${PS} "$@"; fi`);
      stub("lsof", `echo "$(<"${cwds}")"`);
      const saved = {
        PATH: process.env.PATH,
        docker: process.env.WERKMEISTER_DOCKER_BIN,
        engine: process.env.DOCKER_HOST,
      };
      process.env.PATH = bin;
      process.env.WERKMEISTER_DOCKER_BIN = path.join(bin, "docker");
      // The check asks the Engine too; refused at once, never the real one when this file runs without --test.
      process.env.DOCKER_HOST = `unix://${path.join(home, "no-docker.sock")}`;
      const root = path.join(home, "home", "workspace");
      fs.mkdirSync(root, { recursive: true });
      const dirOf = (name) => path.join(fs.realpathSync(root), name);
      const record = (name) => path.join(root, name, ".werkmeister", "sessions", "s1.json");
      const w = {
        home,
        root,
        stub,
        dirOf,
        ws(name, { labels = "focus", memory = "1G" } = {}) {
          const dir = path.join(root, name);
          fs.mkdirSync(path.join(dir, ".werkmeister", "sessions"), { recursive: true });
          fs.writeFileSync(
            path.join(dir, ".werkmeister", "workspace.yml"),
            `labels: [${labels}]\n`,
          );
          fs.writeFileSync(
            path.join(dir, "compose.yml"),
            `services:\n  api:\n    deploy: { resources: { reservations: { memory: ${memory} } } }\n`,
          );
          return dirOf(name);
        },
        pr(name, status) {
          const out = path.join(root, name, "stages", "04_propose", "output");
          fs.mkdirSync(out, { recursive: true });
          fs.writeFileSync(
            path.join(out, "pr-app.md"),
            `---\nrepo: o/app\nbranch: me/x\nbase: main\nstatus: ${status}\nurl: https://x/pr/1\n---\n# x\n`,
          );
        },
        begin(name) {
          const at = new Date().toISOString();
          fs.writeFileSync(
            record(name),
            JSON.stringify({ status: "idle", at, last: at, pid: claude.pid }),
          );
        },
        end: (name) => fs.rmSync(record(name), { force: true }),
        /** A claude process in the workspace with no session record: it sits at the trust prompt. */
        trustPrompt(name) {
          fs.writeFileSync(procs, name ? "4242 claude --remote-control x" : "");
          fs.writeFileSync(cwds, name ? `p4242\nn${dirOf(name)}` : "");
        },
        lines: () => fs.readFileSync(log, "utf8").split("\n").filter(Boolean),
        opened: () =>
          w
            .lines()
            .map(
              (l) =>
                (/([^/]+)\.command$/.exec(l) ??
                  /workspace=([^&]+)/.exec(l) ??
                  /^tmux (.*)$/.exec(l))[1],
            ),
        add: (names, { launcher = "terminal", cap = null } = {}) =>
          addStarts(names.map(dirOf), launcher, cap),
        pass: (ms, platform = "darwin") => startsPass(T0 + ms, platform),
        async states() {
          return Object.fromEntries(
            (await sessionStarts()).entries.map((e) => [
              path.basename(e.workspace),
              `${e.state}: ${e.reason}`,
            ]),
          );
        },
      };
      try {
        return await fn(w);
      } finally {
        process.env.PATH = saved.PATH;
        if (saved.docker === undefined) delete process.env.WERKMEISTER_DOCKER_BIN;
        else process.env.WERKMEISTER_DOCKER_BIN = saved.docker;
        if (saved.engine === undefined) delete process.env.DOCKER_HOST;
        else process.env.DOCKER_HOST = saved.engine;
      }
    },
    { config: `budget: { memory: 8G, sessions: ${sessions}, host_load_mac: 40${budget} }\n` },
  );
}

test("starts go in the order given, one per check", () =>
  wave(
    async (w) => {
      for (const n of ["b", "a", "c"]) w.ws(n);
      await w.add(["b", "a", "c"]);
      await w.pass(0);
      assert.deepEqual(w.opened(), ["b"]);
      assert.deepEqual(await w.states(), {
        b: "starting: in Terminal",
        a: "waiting: after b",
        c: "waiting: after a",
      });
      await w.pass(30 * S);
      assert.deepEqual(w.opened(), ["b"], "the last start isn't confirmed yet");
      w.begin("b");
      await w.pass(31 * S);
      w.begin("a");
      await w.pass(61 * S);
      assert.deepEqual(w.opened(), ["b", "a", "c"]);
    },
    { sessions: 4 },
  ));

test("the rest start after the process that added them has exited", () =>
  wave(async (w) => {
    for (const n of ["a", "b"]) w.ws(n);
    elsewhere(`await m.addStarts(${JSON.stringify(["a", "b"].map(w.dirOf))}, "terminal", null);`);
    await w.pass(0);
    w.begin("a");
    await w.pass(30 * S);
    assert.deepEqual(w.opened(), ["a", "b"]);
  }));

test("never more sessions than the cap, with starts that are slow to appear", () =>
  wave(async (w) => {
    const names = ["a", "b", "c", "d"];
    for (const n of names) w.ws(n);
    await w.add(names);
    // Nothing appears for 9 min: each opened window still holds its slot.
    for (let ms = 0; ms < 9 * MIN; ms += 30 * S) await w.pass(ms);
    assert.deepEqual(w.opened(), ["a", "b"]);
    assert.equal((await w.states()).c, "waiting: sessions 2 of 2");
    w.begin("a");
    await w.pass(9 * MIN);
    assert.deepEqual(w.opened(), ["a", "b"]);
    assert.equal((await w.states()).c, "waiting: sessions 2 of 2", "a late one counts once");
  }));

test("the cap given with add holds for every later start, not budget.sessions", () =>
  wave(
    async (w) => {
      for (const n of ["a", "b", "c"]) w.ws(n);
      await w.add(["a", "b", "c"], { cap: 1 });
      await w.pass(0);
      w.begin("a");
      await w.pass(30 * S);
      assert.equal((await w.states()).b, "waiting: sessions 1 of 1");
      w.end("a");
      await w.pass(60 * S);
      w.begin("b");
      await w.pass(90 * S);
      assert.deepEqual(w.opened(), ["a", "b"]);
      assert.equal((await w.states()).c, "waiting: sessions 1 of 1");
    },
    { sessions: 4 },
  ));

test("a cap of 0 is no limit, and no cap reads budget.sessions at each check", () =>
  wave(
    async (w) => {
      for (const n of ["live", "a", "b"]) w.ws(n);
      w.begin("live");
      await w.add(["a"], { cap: 0 });
      await w.add(["b"]);
      await w.pass(0);
      w.begin("a");
      await w.pass(30 * S);
      assert.deepEqual(w.opened(), ["a"]);
      assert.equal((await w.states()).b, "waiting: sessions 2 of 1");
      fs.writeFileSync(
        process.env.WERKMEISTER_CONFIG_FILE,
        "version: 1\nbudget: { memory: 8G, sessions: 3, host_load_mac: 40 }\n",
      );
      await w.pass(60 * S);
      assert.deepEqual(w.opened(), ["a", "b"]);
    },
    { sessions: 1 },
  ));

test("a fresh process reads the saved list", () =>
  wave(async (w) => {
    w.ws("a");
    await w.add(["a"], { launcher: "vscode", cap: 3 });
    assert.ok(startsPath().startsWith(w.home), startsPath());
    const { added_at, ...saved } = JSON.parse(
      elsewhere("console.log(JSON.stringify(await m.sessionStarts()))"),
    );
    assert.ok(Date.now() - added_at < MIN, `added at ${added_at}`);
    assert.deepEqual(saved, {
      paused: false,
      checked_at: null,
      entries: [
        {
          workspace: w.dirOf("a"),
          launcher: "vscode",
          cap: 3,
          state: "waiting",
          reason: "not checked yet",
          launched_at: null,
        },
      ],
    });
  }));

test("a start saved before the process died is not opened again", () =>
  wave(async (w) => {
    w.ws("a");
    await w.add(["a"]);
    // The daemon dies inside `open`: what is on disk at that moment is all the next one knows.
    const copy = path.join(w.home, "at-open.json");
    w.stub("open", `echo "$(<"${startsPath()}")" >"${copy}"`);
    await w.pass(0);
    assert.equal(JSON.parse(fs.readFileSync(copy, "utf8")).entries[0].launched_at, T0);
    fs.copyFileSync(copy, startsPath());
    w.stub("open", `echo "open $*" >>"${path.join(w.home, "opened.log")}"`);
    for (const ms of [30 * S, 2 * MIN, 20 * MIN]) await w.pass(ms);
    assert.deepEqual(w.opened(), []);
    assert.equal((await w.states()).a, "not-confirmed: no session after 60 s");
  }));

test("a begun session turns its entry started", () =>
  wave(async (w) => {
    w.ws("a");
    await w.add(["a"]);
    await w.pass(0);
    w.begin("a");
    await w.pass(30 * S);
    assert.deepEqual(await w.states(), { a: "started: in Terminal" });
    w.end("a");
    for (const ms of [60 * S, 20 * MIN]) await w.pass(ms);
    assert.deepEqual(w.opened(), ["a"], "never opened again, its session ended or not");
  }));

test("a workspace with a live session is never started", () =>
  wave(async (w) => {
    for (const n of ["a", "b"]) w.ws(n);
    w.begin("a");
    const { live } = await w.add(["a", "b"]);
    assert.deepEqual(live, ["a"]);
    // Opened by hand while it waited.
    w.begin("b");
    await w.pass(0);
    assert.deepEqual(w.opened(), []);
    assert.deepEqual(await w.states(), { b: "started: " });
  }));

test("a session at the trust prompt needs a person", () =>
  wave(async (w) => {
    for (const n of ["a", "b"]) w.ws(n);
    await w.add(["a", "b"]);
    await w.pass(0);
    w.trustPrompt("a");
    await w.pass(30 * S);
    assert.equal(
      (await w.states()).a,
      "needs-person: open but hasn't begun, probably at Claude Code's trust prompt: answer it in its window",
    );
    assert.deepEqual(w.opened(), ["a", "b"], "it doesn't hold up the next one");
    w.trustPrompt(null);
    w.begin("a");
    await w.pass(60 * S);
    assert.equal((await w.states()).a, "started: ");
  }));

test("a session opened by hand and left at the trust prompt is never followed by a second one", () =>
  wave(async (w) => {
    w.ws("a");
    await w.add(["a"]);
    w.trustPrompt("a");
    await w.pass(0);
    w.trustPrompt(null);
    await w.pass(30 * S);
    assert.equal((await w.states()).a, "starting: its window closed before the session began");
    for (const ms of [2 * MIN, 20 * MIN]) await w.pass(ms);
    assert.deepEqual(w.opened(), []);
  }));

test("a session reopened after its window closed reads started, with no old reason", () =>
  wave(async (w) => {
    w.ws("a");
    await w.add(["a"]);
    w.trustPrompt("a");
    await w.pass(0);
    w.trustPrompt(null);
    await w.pass(30 * S);
    w.begin("a");
    await w.pass(45 * S);
    assert.equal((await w.states()).a, "started: ");
  }));

test("no session after 60 s reads not confirmed", () =>
  wave(async (w) => {
    w.ws("a");
    await w.add(["a"]);
    await w.pass(0);
    await w.pass(59 * S);
    assert.equal((await w.states()).a, "starting: in Terminal");
    await w.pass(60 * S);
    assert.equal((await w.states()).a, "not-confirmed: no session after 60 s");
    w.begin("a");
    await w.pass(5 * MIN);
    assert.equal((await w.states()).a, "started: ");
  }));

test("an unconfirmed start frees its slot after 10 min and is not reopened", () =>
  wave(
    async (w) => {
      for (const n of ["a", "b"]) w.ws(n);
      await w.add(["a", "b"]);
      await w.pass(0);
      await w.pass(10 * MIN - S);
      assert.equal((await w.states()).b, "waiting: sessions 1 of 1");
      await w.pass(10 * MIN);
      assert.deepEqual(w.opened(), ["a", "b"]);
      assert.equal((await w.states()).a, "not-confirmed: no session after 60 s");
      await w.add(["a"]);
      assert.equal((await w.states()).a, "waiting: not checked yet", "add tries it again");
    },
    { sessions: 1 },
  ));

test("a second add appends, and re-adding keeps the place", () =>
  wave(async (w) => {
    for (const n of ["a", "b", "c"]) w.ws(n);
    await w.add(["a", "b"], { cap: 2 });
    await w.add(["c", "a"], { launcher: "vscode", cap: 1 });
    const { entries } = await sessionStarts();
    assert.deepEqual(
      entries.map((e) => [path.basename(e.workspace), e.launcher, e.cap]),
      [
        ["a", "vscode", 1],
        ["b", "terminal", 2],
        ["c", "vscode", 1],
      ],
    );
  }));

test("re-adding one that is starting opens no second window", () =>
  wave(async (w) => {
    w.ws("a");
    await w.add(["a"]);
    await w.pass(0);
    await w.add(["a"]);
    await w.pass(30 * S);
    assert.deepEqual(w.opened(), ["a"]);
    assert.equal((await w.states()).a, "starting: in Terminal");
  }));

test("add drops the started entries of the last wave", () =>
  wave(async (w) => {
    for (const n of ["a", "b"]) w.ws(n);
    await w.add(["a"]);
    await w.pass(0);
    w.begin("a");
    await w.pass(30 * S);
    await w.add(["b"]);
    assert.deepEqual(Object.keys(await w.states()), ["b"]);
  }));

test("failed and unconfirmed entries don't hold up the rest", () =>
  wave(
    async (w) => {
      w.ws("big", { memory: "9G" });
      for (const n of ["slow", "next"]) w.ws(n);
      await w.add(["big", "slow", "next"]);
      await w.pass(0);
      await w.pass(61 * S);
      assert.deepEqual(w.opened(), ["slow", "next"]);
      assert.deepEqual(await w.states(), {
        big: "failed: needs 9.0 GiB, more than the whole budget",
        slow: "not-confirmed: no session after 60 s",
        next: "starting: in Terminal",
      });
    },
    { sessions: 4 },
  ));

test("a workspace that never fits is failed, and the next one starts", () =>
  wave(async (w) => {
    w.ws("big", { memory: "9G" });
    w.ws("a");
    await w.add(["big", "a"]);
    await w.pass(0);
    assert.deepEqual(w.opened(), ["a"]);
    assert.equal((await w.states()).big, "failed: needs 9.0 GiB, more than the whole budget");
  }));

test("a start that can't open shows the error and the next one starts", () =>
  wave(async (w) => {
    // 5 + 5 of 8 GiB: the second fits only once the first has given its room back.
    for (const n of ["a", "b"]) w.ws(n, { memory: "5G" });
    await w.add(["a", "b"]);
    const log = path.join(w.home, "opened.log");
    w.stub("open", `case "$*" in *a.command) exit 1;; esac; echo "open $*" >>"${log}"`);
    await w.pass(0);
    const states = await w.states();
    assert.match(states.a, /^failed: Could not open Terminal: /);
    assert.equal(states.b, "starting: in Terminal");
    const scripts = path.join(path.dirname(startsPath()), "starts");
    assert.deepEqual(fs.readdirSync(scripts), ["b.command"], "no prompt is left behind");
    await w.pass(20 * MIN);
    assert.deepEqual(w.opened(), ["b"], "a failed start is not tried again");
  }));

test("a workspace whose folder is gone is failed, not started", () =>
  wave(async (w) => {
    for (const n of ["a", "b"]) w.ws(n);
    await w.add(["a", "b"]);
    fs.rmSync(w.dirOf("a"), { recursive: true });
    await w.pass(0);
    assert.equal((await w.states()).a, "failed: its folder is gone");
    assert.deepEqual(w.opened(), ["b"]);
  }));

test("a start that doesn't fit waits, and a started one's room is reserved", () =>
  wave(async (w) => {
    for (const n of ["a", "b"]) w.ws(n, { memory: "5G" });
    await w.add(["a", "b"]);
    await w.pass(0);
    w.begin("a");
    await w.pass(30 * S);
    assert.deepEqual(w.opened(), ["a"]);
    assert.equal((await w.states()).b, "waiting: needs 5.0 GiB, not free yet");
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(startingPath(), "utf8"))), ["a"]);
  }));

test("a queued workspace holds every start", () =>
  wave(async (w) => {
    w.ws("a");
    const queued = w.ws("queued");
    await w.add(["a"]);
    fs.writeFileSync(
      path.join(queued, ".werkmeister", "waiting.json"),
      JSON.stringify({ position: 1, reason: "waiting for capacity", since: new Date() }),
    );
    const dir = path.dirname(startsPath());
    fs.writeFileSync(
      path.join(dir, "leases.json"),
      JSON.stringify({ queued: { slot: 1, workspace: queued } }),
    );
    fs.writeFileSync(path.join(dir, "queue.json"), JSON.stringify(["queued"]));
    await w.pass(0);
    assert.deepEqual(w.opened(), []);
    assert.equal((await w.states()).a, "waiting: 1 workspace waits for room first");
  }));

test("a Mac load over the limit holds every start", () =>
  wave(async (w) => {
    w.ws("a");
    await w.add(["a"]);
    const real = { platform: process.platform, loadavg: os.loadavg };
    const load = (n) => {
      os.loadavg = () => [n, n, n];
      syncBuiltinESMExports();
    };
    Object.defineProperty(process, "platform", { value: "darwin" });
    try {
      load(70.2);
      await w.pass(0);
      assert.deepEqual(w.opened(), []);
      assert.equal(
        (await w.states()).a,
        "waiting: Mac load 70.2 is over 40 (budget.host_load_mac)",
      );
      load(3);
      await w.pass(30 * S);
      assert.deepEqual(w.opened(), ["a"]);
    } finally {
      os.loadavg = real.loadavg;
      syncBuiltinESMExports();
      Object.defineProperty(process, "platform", { value: real.platform });
    }
  }));

test("an unreadable Docker holds the list and starts nothing", () =>
  wave(async (w) => {
    w.ws("a");
    await w.add(["a"]);
    w.stub("docker", "exit 1");
    await w.pass(0);
    assert.deepEqual(w.opened(), []);
    assert.equal((await w.states()).a, "waiting: Docker isn't answering");
  }));

test("a session whose PRs are all open or merged uses no slot", () =>
  wave(
    async (w) => {
      for (const n of ["review", "merged", "draft", "a"]) w.ws(n);
      for (const n of ["review", "merged", "draft"]) w.begin(n);
      w.pr("review", "open");
      w.pr("merged", "merged");
      w.pr("draft", "draft");
      await w.add(["a"]);
      await w.pass(0);
      assert.deepEqual(w.opened(), []);
      assert.equal((await w.states()).a, "waiting: sessions 1 of 1");
      // Its PR opens while the list waits.
      w.pr("draft", "open");
      await w.pass(30 * S);
      assert.deepEqual(w.opened(), ["a"]);
    },
    { sessions: 1 },
  ));

test("a paused list starts nothing", () =>
  wave(async (w) => {
    w.ws("a");
    await w.add(["a"]);
    await pauseStarts(true);
    await w.pass(0);
    assert.deepEqual(w.opened(), []);
    assert.deepEqual(await w.states(), { a: "waiting: the list is paused" });
    await pauseStarts(false);
    await w.pass(30 * S);
    assert.deepEqual(w.opened(), ["a"]);
  }));

test("remove takes out one entry", () =>
  wave(async (w) => {
    for (const n of ["a", "b"]) w.ws(n);
    await w.add(["a", "b"]);
    await removeStart("a");
    await assert.rejects(removeStart("a"), /a isn't on the list/);
    await w.pass(0);
    assert.deepEqual(w.opened(), ["b"]);
    await assert.rejects(removeStart("b"), /b is starting right now/);
    assert.deepEqual(Object.keys(await w.states()), ["b"]);
  }));

test("clear empties the list but keeps one that is opening", () =>
  wave(async (w) => {
    for (const n of ["a", "b"]) w.ws(n);
    await w.add(["a", "b"], { cap: 1 });
    await w.pass(0);
    await clearStarts();
    assert.deepEqual(Object.keys(await w.states()), ["a"]);
    await w.pass(61 * S);
    await clearStarts();
    assert.deepEqual(await w.states(), {});
  }));

test("an unreadable list starts nothing and is not overwritten", () =>
  wave(async (w) => {
    w.ws("a");
    await w.add(["a"]);
    for (const bad of ['{"paused":', "[]", '{"paused":false,"entries":[{"workspace":"/x"}]}']) {
      fs.writeFileSync(startsPath(), bad);
      for (const change of [
        () => w.pass(0),
        () => w.add(["a"]),
        () => removeStart("a"),
        () => pauseStarts(true),
      ])
        await assert.rejects(change(), { code: "STARTS_UNREADABLE" });
      assert.equal(fs.readFileSync(startsPath(), "utf8"), bad);
    }
    assert.deepEqual(w.opened(), []);
    await clearStarts();
    assert.deepEqual(await w.states(), {});
  }));

test("add refuses a folder outside the root, a missing one and an unlabelled one, and saves nothing", () =>
  wave(async (w) => {
    w.ws("a");
    w.ws("plain", { labels: "" });
    const outside = path.join(w.home, "outside");
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(w.root, "link"));
    for (const [dir, why] of [
      [outside, /isn't a folder directly under/],
      [path.join(w.root, "link"), /isn't a folder directly under/],
      [path.join(w.root, "a", ".werkmeister"), /isn't a folder directly under/],
      [path.join(w.root, "missing"), /No workspace at/],
      [path.join(w.root, "plain"), /isn't labelled focus/],
    ])
      await assert.rejects(addStarts([w.dirOf("a"), dir], "terminal", null), why);
    assert.ok(!fs.existsSync(startsPath()));
  }));

test("the start prompt is read at the start, not at add", () =>
  wave(async (w) => {
    const dir = w.ws("a");
    await w.add(["a"]);
    const decisions = "Ask Jay about this";
    fs.writeFileSync(path.join(dir, ".werkmeister", "next-wave-decisions.txt"), decisions);
    fs.writeFileSync(
      path.join(dir, ".werkmeister", "workspace.yml"),
      "labels: [focus]\nmodel: opus\n",
    );
    await w.pass(0);
    const file = path.join(path.dirname(startsPath()), "starts", "a.command");
    for (const f of [path.dirname(file), file])
      assert.equal(fs.statSync(f).mode & 0o077, 0, `${f} is this user's only`);
    // Run it as Terminal would: the prompt arrives as one argument, and the file is gone.
    const ran = path.join(w.home, "claude.log");
    w.stub("claude", `printf '%s\\n' "$PWD" "$@" >"${ran}"`);
    w.stub("rm", 'exec /bin/rm "$@"');
    execFileSync(file, [], RUN);
    const said = fs.readFileSync(ran, "utf8");
    assert.ok(said.startsWith(`${dir}\n--model\nopus\n--remote-control\na\n`), said);
    assert.match(said, /start the run/);
    assert.ok(said.endsWith(`\n\n${READ_DECISIONS}\n`), said);
    assert.ok(!said.includes(decisions), "the session reads the file itself");
    assert.ok(!fs.existsSync(file));
  }));

test("a vscode entry opens the VS Code link, a terminal entry a Terminal window", () =>
  wave(async (w) => {
    for (const n of ["a", "b"]) w.ws(n);
    w.stub("pgrep", '[ "$*" = "-ax Code" ]');
    await w.add(["a"], { launcher: "vscode" });
    await w.add(["b"]);
    await w.pass(0);
    assert.equal((await w.states()).a, "starting: in VS Code");
    w.begin("a");
    await w.pass(30 * S);
    const [code, terminal] = w.lines();
    assert.match(
      code,
      /^open vscode:\/\/jbbz\.werkmeister-vscode\/claude\?workspace=a&mode=new&remote_control=1&prompt=/,
    );
    assert.match(terminal, /^open -a Terminal .*\/scheduler\/starts\/b\.command$/);
  }));

test("VS Code closed, or unknown, opens Terminal and says so", () =>
  wave(async (w) => {
    for (const n of ["a", "b"]) w.ws(n);
    await w.add(["a", "b"], { launcher: "vscode" });
    await w.pass(0);
    w.begin("a");
    w.stub("pgrep", "exit 3");
    await w.pass(30 * S);
    assert.deepEqual(await w.states(), {
      a: "started: in Terminal: VS Code wasn't running",
      b: "starting: in Terminal: VS Code wasn't running",
    });
    assert.ok(w.lines().every((l) => l.startsWith("open -a Terminal ")));
  }));

test("off macOS a start runs in tmux, and its entry says how to attach", () =>
  wave(async (w) => {
    w.ws("a.b");
    await w.add(["a.b"], { launcher: "vscode" });
    await w.pass(0, "linux");
    w.trustPrompt("a.b");
    await w.pass(30 * S, "linux");
    const [entry] = (await sessionStarts()).entries;
    assert.equal(entry.attach, "tmux attach -t '=a_b'");
    assert.match(entry.reason, /answer it: tmux attach -t '=a_b'$/);
    assert.deepEqual(w.opened(), ["a_b"]);
  }));

test("add refuses a folder name that a shell, tmux or claude could read as more than a name", () =>
  wave(async (w) => {
    for (const n of ["--dangerously-skip-permissions", "a#(touch x)", "a b", "a'b", "a\nb", "ü"]) {
      w.ws(n);
      await assert.rejects(w.add([n]), /can't be opened by the daemon: its name may have only/, n);
    }
    assert.ok(!fs.existsSync(startsPath()));
    w.ws("sw-1_a.B");
    await w.add(["sw-1_a.B"]);
  }));

test("a closed-out or abandoned workspace is refused, at add and at its turn", () =>
  wave(async (w) => {
    for (const n of ["closed", "dropped", "b"]) w.ws(n);
    const close = () => fs.writeFileSync(path.join(w.dirOf("closed"), "closeout.md"), "done\n");
    close();
    w.pr("dropped", "abandoned");
    await assert.rejects(w.add(["closed"]), /closed is closed-out/);
    await assert.rejects(w.add(["dropped"]), /dropped is abandoned/);
    fs.rmSync(path.join(w.dirOf("closed"), "closeout.md"));
    await w.add(["closed", "b"]);
    close();
    await w.pass(0);
    assert.match((await w.states()).closed, /^failed: closed is closed-out/);
    assert.deepEqual(w.opened(), ["b"]);
  }));

test("a workspace that lost its focus label or became a link is failed, not started", () =>
  wave(async (w) => {
    for (const n of ["a", "b", "c"]) w.ws(n);
    await w.add(["a", "b", "c"]);
    fs.writeFileSync(path.join(w.dirOf("a"), ".werkmeister", "workspace.yml"), "labels: []\n");
    fs.renameSync(w.dirOf("b"), path.join(w.home, "moved"));
    fs.symlinkSync(path.join(w.home, "moved"), w.dirOf("b"));
    await w.pass(0);
    const states = await w.states();
    assert.match(states.a, /^failed: a isn't labelled focus/);
    assert.match(states.b, /^failed: .*isn't a folder directly under/);
    assert.deepEqual(w.opened(), ["c"]);
  }));

test("a link to another focus workspace is failed, not started", () =>
  wave(async (w) => {
    for (const n of ["a", "b"]) w.ws(n);
    await w.add(["a"]);
    fs.rmSync(w.dirOf("a"), { recursive: true });
    fs.symlinkSync(w.dirOf("b"), w.dirOf("a"));
    await w.pass(0);
    assert.equal((await w.states()).a, "failed: a is now a link to another folder");
    assert.deepEqual(w.opened(), []);
  }));

test("an error about one workspace shows as its reason, and the next one starts", () =>
  wave(async (w) => {
    w.ws("bad", { memory: "2GiB" });
    w.ws("b");
    await w.add(["bad", "b"]);
    await w.pass(0);
    assert.match((await w.states()).bad, /^waiting: .*2GiB/);
    assert.deepEqual(w.opened(), ["b"]);
    w.begin("b");
    w.ws("bad");
    await w.pass(30 * S);
    assert.deepEqual(w.opened(), ["b", "bad"], "tried again once it is fixed");
  }));

test("VS Code that can't open is failed, without the prompt in the error", () =>
  wave(async (w) => {
    w.ws("a");
    w.stub("pgrep", "exit 0");
    w.stub("open", "exit 1");
    await w.add(["a"], { launcher: "vscode" });
    await w.pass(0);
    assert.deepEqual(await w.states(), { a: "failed: Could not open VS Code" });
  }));

test("a start that can't open keeps its own feature up in the queue", () =>
  wave(async (w) => {
    const a = w.ws("a");
    await w.add(["a"]);
    fs.writeFileSync(
      path.join(a, ".werkmeister", "waiting.json"),
      JSON.stringify({ position: 1, reason: "waiting for capacity", since: new Date() }),
    );
    const dir = path.dirname(startsPath());
    fs.writeFileSync(
      path.join(dir, "leases.json"),
      JSON.stringify({ a: { slot: 1, workspace: a } }),
    );
    fs.writeFileSync(path.join(dir, "queue.json"), JSON.stringify(["a"]));
    w.stub("open", "exit 1");
    await w.pass(0);
    assert.match((await w.states()).a, /^failed: Could not open Terminal/);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "queue.json"), "utf8")), ["a"]);
  }));

test("with a CPU budget the reason names the CPUs too", () =>
  wave(
    async (w) => {
      w.ws("a", { memory: "9G" });
      await w.add(["a"]);
      await w.pass(0);
      assert.match(
        (await w.states()).a,
        /^failed: needs [\d.]+ CPUs, 9\.0 GiB, more than the whole budget$/,
      );
    },
    { budget: ", cpus: 4" },
  ));

test("the daemon never opens the decisions file, whatever it is", { timeout: 20_000 }, () =>
  wave(
    async (w) => {
      const file = (n) => path.join(w.dirOf(n), ".werkmeister", "next-wave-decisions.txt");
      const script = (n) =>
        fs.readFileSync(path.join(path.dirname(startsPath()), "starts", `${n}.command`), "utf8");
      for (const n of ["link", "pipe", "unknown", "none"]) w.ws(n);
      const secret = path.join(w.home, "secret");
      fs.writeFileSync(secret, "not for the prompt");
      fs.symlinkSync(secret, file("link"));
      execFileSync("/usr/bin/mkfifo", [file("pipe")], RUN);
      const { lstat } = fsp;
      fsp.lstat = (p, ...rest) =>
        p === file("unknown")
          ? Promise.reject(Object.assign(new Error("EIO"), { code: "EIO" }))
          : lstat(p, ...rest);
      try {
        await w.add(["link", "pipe", "unknown", "none"]);
        await w.pass(0);
        for (const [i, n] of ["link", "pipe", "unknown"].entries()) {
          w.begin(n);
          await w.pass((i + 1) * 30 * S);
        }
      } finally {
        fsp.lstat = lstat;
      }
      assert.deepEqual(w.opened(), ["link", "pipe", "unknown", "none"]);
      for (const n of ["link", "pipe", "unknown"]) assert.ok(script(n).includes(READ_DECISIONS), n);
      assert.ok(!script("link").includes("not for the prompt"));
      assert.ok(!script("none").includes("next-wave-decisions"));
    },
    { sessions: 0 },
  ),
);

test("a window that is slow to open keeps its slot and its script", () =>
  wave(
    async (w) => {
      for (const n of ["a", "b"]) w.ws(n);
      await w.add(["a", "b"]);
      w.stub("open", "exec /bin/sleep 60");
      process.env.WERKMEISTER_OPEN_TIMEOUT_MS = "500";
      try {
        await w.pass(0);
      } finally {
        delete process.env.WERKMEISTER_OPEN_TIMEOUT_MS;
      }
      assert.deepEqual(await w.states(), { a: "starting: in Terminal", b: "waiting: after a" });
      const scripts = path.join(path.dirname(startsPath()), "starts");
      assert.deepEqual(fs.readdirSync(scripts), ["a.command"], "its window may still run it");
      await w.pass(61 * S);
      assert.deepEqual(await w.states(), {
        a: "not-confirmed: no session after 60 s",
        b: "waiting: sessions 1 of 1",
      });
    },
    { sessions: 1 },
  ));

test("a compose.yml that is a pipe or an endless device doesn't stop the daemon", () =>
  wave(async (w) => {
    for (const n of ["a", "b"]) w.ws(n);
    await w.add(["a", "b"]);
    fs.rmSync(path.join(w.dirOf("a"), "compose.yml"));
    execFileSync("/usr/bin/mkfifo", [path.join(w.dirOf("a"), "compose.yml")], RUN);
    fs.rmSync(path.join(w.dirOf("b"), "compose.yml"));
    fs.symlinkSync("/dev/zero", path.join(w.dirOf("b"), "compose.yml"));
    // In a process of its own: a blocked read stops every timer, this test's time limit too.
    elsewhere('await m.startsPass(Date.now(), "darwin")');
    assert.deepEqual(await w.states(), { a: "starting: in Terminal", b: "waiting: after a" });
    w.begin("a");
    elsewhere('await m.startsPass(Date.now(), "darwin")');
    assert.deepEqual(w.opened(), ["a", "b"]);
  }));

for (const file of ["package-lock.json", "pnpm-lock.yaml", ".turbo/.werkmeister-install-hash"])
  test(`a pipe as the install's ${file} doesn't stop the daemon`, () =>
    wave(async (w) => {
      const dir = w.ws("a");
      const tree = path.join(dir, "code");
      fs.writeFileSync(
        path.join(dir, "compose.yml"),
        `services:\n  install:\n    image: node:22\n    labels: { com.werkmeister.role: setup }\n    volumes: ["${tree}:/app"]\n`,
      );
      fs.mkdirSync(path.join(tree, ".turbo"), { recursive: true });
      execFileSync("/usr/bin/mkfifo", [path.join(tree, file)], RUN);
      await w.add(["a"]);
      // In a process of its own, as above.
      elsewhere('await m.startsPass(Date.now(), "darwin")');
      assert.deepEqual(w.opened(), ["a"]);
    }));

test("a VS Code that is slow to open counts as opened, and one that can't be looked up opens Terminal", () =>
  wave(async (w) => {
    for (const n of ["a", "b"]) w.ws(n);
    await w.add(["a", "b"], { launcher: "vscode" });
    try {
      w.stub("pgrep", "exit 0");
      // It fails if nothing cuts it off, so the time limit is tested too.
      w.stub("open", "/bin/sleep 60; exit 1");
      process.env.WERKMEISTER_OPEN_TIMEOUT_MS = "5000";
      await w.pass(0);
      assert.equal((await w.states()).a, "starting: in VS Code");
      w.begin("a");
      w.stub("pgrep", "exec /bin/sleep 60");
      process.env.WERKMEISTER_OPEN_TIMEOUT_MS = "500";
      await w.pass(30 * S);
    } finally {
      delete process.env.WERKMEISTER_OPEN_TIMEOUT_MS;
    }
    assert.equal((await w.states()).b, "starting: in Terminal: VS Code wasn't running");
  }));

test("a start that can't open shows its own error when its room can't be given back", () =>
  wave(async (w) => {
    w.ws("a");
    await w.add(["a"]);
    const queue = path.join(path.dirname(startsPath()), "queue.json");
    w.stub("open", `/bin/rm -rf "${queue}"; /bin/mkdir -p "${queue}/x"; exit 1`);
    await w.pass(0);
    assert.match((await w.states()).a, /^failed: Could not open Terminal: /);
  }));

test("sessionsFull counts a held start once, whether or not its session has appeared", () =>
  wave(async (w) => {
    const [a, b] = ["a", "b"].map((n) => w.ws(n));
    assert.equal(await sessionsFull(b, 1), null);
    assert.deepEqual(await sessionsFull(b, 1, [a]), { live: 1, limit: 1 });
    w.begin("a");
    assert.deepEqual(await sessionsFull(b, 1, [a]), { live: 1, limit: 1 });
  }));
