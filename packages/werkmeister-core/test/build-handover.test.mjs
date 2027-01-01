// SW-1708: an autonomous run did all four stages in one session and filled its window. The stage before the build
// now ends the turn, and the Stop hook opens the build stage in a new session, in the same tmux session.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { sessionHolder } from "../dist/agent_state.js";
import { idleStopFeature } from "../dist/lifecycle.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { strategyById } from "../dist/strategies/index.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

const BEFORE_BUILD = {
  feature: "02_spec",
  bugfix: "01_reproduce",
  incident: "01_reproduce",
  refactor: "01_scope",
  "w9r-extension": "01_design",
};

/** An icm workspace under *home*, rendered by the real init. */
function initWs(home, workType, autonomous) {
  const root = path.join(home, "features", `${workType}-ws`);
  fs.mkdirSync(path.join(root, ".werkmeister"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".werkmeister", "workspace.yml"),
    `context_strategy: icm\nwork_type: ${workType}\nfeature: demo\nservices: api\nautonomous: "${autonomous}"\nstarting_prompt: p\n`,
  );
  withReporter(collectingReporter(), () =>
    strategyById("icm").init({
      workspaceRoot: root,
      workspaceName: path.basename(root),
      repos: [["repo", "me/demo"]],
      task: "t",
      meta: { FEATURE: "demo", SERVICES: "api" },
      inputs: { work_type: workType, starting_prompt: "p", autonomous: String(autonomous) },
      hasServiceMap: false,
      configOverride: null,
    }),
  );
  return root;
}

const contract = (root, dir) =>
  fs.readFileSync(path.join(root, "stages", dir, "CONTEXT.md"), "utf8");

/** Runs the agent-state hook as Claude Code does, in tmux pane %7 of session *tmuxSession*. */
async function stopHook(
  home,
  root,
  { tmuxSession = path.basename(root), respawn = "exit 0", env = {}, input = {}, platform } = {},
) {
  const bin = path.join(home, "bin");
  const log = path.join(home, "tmux.log");
  const marker = path.join(root, ".werkmeister", "handover.json");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(log, "");
  fs.writeFileSync(
    path.join(bin, "tmux"),
    `#!/bin/bash
case "$1" in
  display-message) echo "${tmuxSession}";;
  respawn-pane) [ -f "${marker}" ] && m=marked || m=unmarked; echo "$m $*" >>"${log}"; ${respawn};;
  *) echo "$*" >>"${log}";;
esac
`,
    { mode: 0o755 },
  );
  const entry = new URL("../dist/agent_state.js", import.meta.url).href;
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `${platform ? `Object.defineProperty(process, "platform", { value: "${platform}" });` : ""}
      (await import(${JSON.stringify(entry)})).main()`,
    ],
    {
      // Stub-only PATH: the hook must never reach a real tmux.
      env: {
        HOME: home,
        PATH: bin,
        TMUX: "/stub,1,0",
        TMUX_PANE: "%7",
        CLAUDE_PROJECT_DIR: root,
        ...env,
      },
      cwd: root,
      timeout: 30_000,
    },
  );
  let stdout = "";
  child.stdout.on("data", (d) => {
    stdout += d;
  });
  child.stdin.end(
    JSON.stringify({ hook_event_name: "Stop", session_id: "old-session", cwd: root, ...input }),
  );
  await new Promise((resolve, reject) => child.on("error", reject).on("close", resolve));
  return { stdout, calls: fs.readFileSync(log, "utf8").split("\n").filter(Boolean), marker };
}

/** The stage before the build is written, settled and committed. */
function finishReproduce(root, status = "decided") {
  fs.writeFileSync(
    path.join(root, "stages/01_reproduce/output/repro.md"),
    `# Repro\n\nstatus: ${status}\n`,
  );
  const done = path.join(root, ".werkmeister", "stage-done");
  fs.mkdirSync(done, { recursive: true });
  fs.writeFileSync(path.join(done, "01_reproduce"), "");
}

for (const [workType, dir] of Object.entries(BEFORE_BUILD)) {
  test(`${workType}: an autonomous ${dir} ends its turn for a new session; the others start the next stage`, async () => {
    await withSandboxHome(async (home) => {
      const root = initWs(home, workType, true);
      assert.match(
        contract(root, dir),
        /end your turn: werkmeister opens the next stage in a new session/,
      );
      assert.doesNotMatch(contract(root, dir), /Then start the next stage without asking\./);
      for (const other of fs.readdirSync(path.join(root, "stages")).filter((d) => d !== dir))
        assert.doesNotMatch(contract(root, other), /werkmeister opens the next stage/, other);
    });
  });

  test(`${workType}: a run with human checks always offers a new session at ${dir}`, async () => {
    await withSandboxHome(async (home) => {
      const root = initWs(home, workType, false);
      assert.match(
        contract(root, dir),
        /The next stage is the build: offer to start it in a new session, however full this one is/,
      );
    });
  });
}

test("the stop after the stage before the build replaces the session in its own tmux pane, once", async () => {
  await withSandboxHome(async (home) => {
    const root = initWs(home, "bugfix", true);
    finishReproduce(root);
    const first = await stopHook(home, root);
    assert.equal(first.calls.length, 1);
    // The hook dies with the old session, so the marker is written before the swap.
    assert.match(first.calls[0], /^marked respawn-pane -k -t %7 .*claude/);
    assert.match(first.calls[0], /02_fix/);
    assert.ok(first.marker.startsWith(home), "the marker is under the test's HOME");
    assert.deepEqual((await stopHook(home, root)).calls, [], "a second stop opens nothing");
  });
});

test("a stop with an item still proposed, or with the stage unfinished, opens nothing", async () => {
  await withSandboxHome(async (home) => {
    const root = initWs(home, "bugfix", true);
    assert.deepEqual((await stopHook(home, root)).calls, []);
    finishReproduce(root, "proposed");
    const r = await stopHook(home, root);
    assert.deepEqual(r.calls, []);
    assert.ok(!fs.existsSync(r.marker));
    finishReproduce(root);
    assert.equal((await stopHook(home, root)).calls.length, 1, "the same stop, settled, does");
  });
});

test("a run with human checks is never replaced", async () => {
  await withSandboxHome(async (home) => {
    const root = initWs(home, "bugfix", false);
    // Autonomy turned off after the render: the contract still has the handover line.
    fs.appendFileSync(
      path.join(root, "stages/01_reproduce/CONTEXT.md"),
      "werkmeister opens the next stage in a new session\n",
    );
    finishReproduce(root);
    assert.deepEqual((await stopHook(home, root)).calls, []);
  });
});

test("background work, another harness and an older contract hand nothing over", async () => {
  await withSandboxHome(async (home) => {
    const root = initWs(home, "bugfix", true);
    finishReproduce(root);
    const busy = await stopHook(home, root, { input: { background_tasks: [{ id: "t1" }] } });
    assert.deepEqual(busy.calls, []);
    const codex = await stopHook(home, root, { env: { WERKMEISTER_HOOK_HARNESS: "codex" } });
    assert.deepEqual(codex.calls, []);
    const file = path.join(root, "stages/01_reproduce/CONTEXT.md");
    const rendered = fs.readFileSync(file, "utf8");
    fs.writeFileSync(file, rendered.replaceAll("opens the next stage", "does nothing"));
    assert.deepEqual((await stopHook(home, root)).calls, []);
    fs.writeFileSync(file, rendered);
    assert.equal((await stopHook(home, root)).calls.length, 1, "the same stop, with none, does");
  });
});

test("a headless run is told to go on itself", async () => {
  await withSandboxHome(async (home) => {
    const root = initWs(home, "bugfix", true);
    finishReproduce(root);
    const r = await stopHook(home, root, { env: { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" } });
    assert.deepEqual(r.calls, []);
    assert.match(JSON.parse(r.stdout).reason, /headless.*start stages\/02_fix here/);
  });
});

test("a session that stays open is marked as handed over and holds the workspace no more", async () => {
  await withSandboxHome(async (home) => {
    const root = initWs(home, "bugfix", true);
    finishReproduce(root);
    const { stdout, calls } = await stopHook(home, root, { tmuxSession: "someone-else" });
    assert.match(calls[0], /^new-session -d -s bugfix-ws /);
    assert.match(JSON.parse(stdout).systemMessage, /goes on in a new session, at stages\/02_fix/);
    const file = path.join(root, ".werkmeister/sessions/old-session.json");
    const record = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(record.handedOver, true);

    await withHarness(home, (pid) => {
      const live = { ...record, pid };
      fs.writeFileSync(file, JSON.stringify({ ...live, handedOver: undefined }));
      assert.equal(sessionHolder(root, "new-session")?.id, "old-session");
      fs.writeFileSync(file, JSON.stringify(live));
      assert.equal(sessionHolder(root, "new-session"), null);
    });
  });
});

test("the old session's end leaves the containers up, for ten minutes", async () => {
  await withSandboxHome(async (home) => {
    const root = initWs(home, "bugfix", true);
    finishReproduce(root);
    const { marker } = await stopHook(home, root);
    const idle = (sessionId) =>
      idleStopFeature({
        feature: "demo",
        workspaceRoot: root,
        sessionId,
        reason: null,
        entrypoint: null,
      });
    fs.rmSync(path.join(root, ".werkmeister/sessions"), { recursive: true, force: true });
    assert.equal(idle("old-session"), null);
    assert.equal(idle("another"), "demo");
    const m = JSON.parse(fs.readFileSync(marker, "utf8"));
    m.at = new Date(Date.now() - 11 * 60_000).toISOString();
    fs.writeFileSync(marker, JSON.stringify(m));
    assert.equal(idle("old-session"), "demo");
  });
});

test("a pane of another tmux session is never replaced", async () => {
  await withSandboxHome(async (home) => {
    const root = initWs(home, "bugfix", true);
    finishReproduce(root);
    const { calls } = await stopHook(home, root, { tmuxSession: "someone-else" });
    assert.ok(!calls.some((c) => c.includes("respawn-pane")), calls.join("\n"));
  });
});

test("when the new session can't open, the stop is blocked and the old session goes on", async () => {
  await withSandboxHome(async (home) => {
    const root = initWs(home, "bugfix", true);
    finishReproduce(root);
    const { stdout } = await stopHook(home, root, { respawn: "echo no pane >&2; exit 1" });
    const out = JSON.parse(stdout);
    assert.equal(out.decision, "block");
    assert.match(out.reason, /no pane/);
    assert.match(out.reason, /start stages\/02_fix here/);
  });
});

test("a paused workspace hands nothing over, and does once resumed", async () => {
  await withSandboxHome(async (home) => {
    const root = initWs(home, "bugfix", true);
    finishReproduce(root);
    const paused = path.join(root, ".werkmeister", "paused.json");
    fs.writeFileSync(paused, JSON.stringify({ at: new Date().toISOString(), containers: [] }));
    const r = await stopHook(home, root);
    assert.deepEqual([r.calls, r.stdout], [[], ""]);
    assert.ok(!fs.existsSync(r.marker), "the one handover is kept");
    fs.rmSync(paused);
    assert.equal((await stopHook(home, root)).calls.length, 1);
  });
});

test("a finished stage held up by a background task or a missing commit blocks once, naming it", async () => {
  for (const [committed, input, named] of [
    [true, { background_tasks: [{ id: "t1" }] }, /background task/],
    [false, {}, /isn't committed/],
  ])
    await withSandboxHome(async (home) => {
      const root = initWs(home, "bugfix", true);
      finishReproduce(root);
      if (!committed) fs.rmSync(path.join(root, ".werkmeister", "stage-done"), { recursive: true });
      const file = session(root, "old-session", { status: "busy" });
      const first = await stopHook(home, root, { input });
      assert.deepEqual(first.calls, []);
      assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).status, "busy", "the turn goes on");
      const out = JSON.parse(first.stdout);
      assert.equal(out.decision, "block");
      assert.match(out.reason, named);
      assert.equal((await stopHook(home, root, { input })).stdout, "", "asked once");
      assert.ok(!fs.existsSync(first.marker));
    });
});

test("once the build has started in this session, a stop hands nothing over", async () => {
  for (const [tool_name, tool_input, started, cwd = ""] of [
    ["Read", (root) => ({ file_path: path.join(root, "stages/02_fix/CONTEXT.md") }), true],
    ["Bash", () => ({ command: "cat stages/02_fix/CONTEXT.md" }), true],
    ["Edit", (root) => ({ file_path: path.join(root, "code/repo/a.js") }), true],
    [
      "Edit",
      (root) => ({ file_path: path.join(root, "stages/01_reproduce/output/repro.md") }),
      false,
    ],
    ["Read", (root) => ({ file_path: path.join(root, "code/repo/a.js") }), false],
    ["Bash", () => ({ command: "ls stages/02_fix/output" }), false],
    // A note at the root is not the build.
    ["Write", (root) => ({ file_path: path.join(root, "issue-body.md") }), false],
    ["Bash", () => ({ command: "cat ../02_fix/CONTEXT.md" }), true],
    ["Bash", () => ({ command: "cat CONTEXT.md" }), true, "stages/02_fix"],
    // An older workspace's repo folder, at the root.
    ["Edit", (root) => ({ file_path: path.join(root, "oldrepo/a.js") }), true],
  ])
    await withSandboxHome(async (home) => {
      const root = initWs(home, "bugfix", true);
      finishReproduce(root);
      fs.mkdirSync(path.join(root, "oldrepo", ".git"), { recursive: true });
      const input = { hook_event_name: "PostToolUse", tool_name, tool_input: tool_input(root) };
      await stopHook(home, root, { input: { ...input, cwd: path.join(root, cwd) } });
      const { calls } = await stopHook(home, root);
      assert.equal(
        calls.length,
        started ? 0 : 1,
        `${tool_name} ${JSON.stringify(input.tool_input)}`,
      );
    });
});

test("code edited before the earlier stage is settled is not the build", async () => {
  await withSandboxHome(async (home) => {
    const root = initWs(home, "bugfix", true);
    const tool_input = { file_path: path.join(root, "code/repo/a.test.js") };
    const input = { hook_event_name: "PostToolUse", tool_name: "Write", tool_input };
    await stopHook(home, root, { input });
    finishReproduce(root);
    assert.equal((await stopHook(home, root)).calls.length, 1);
  });
});

/** Runs *fn* with the pid of a live process `ps` names `claude`, as a harness is. */
async function withHarness(home, fn) {
  const claude = path.join(home, "claude");
  // A copy of sh, not sleep: where coreutils is one binary (Ubuntu 26.04), a copy named `claude` exits.
  fs.copyFileSync("/bin/sh", claude);
  fs.chmodSync(claude, 0o755);
  fs.mkdirSync(path.join(home, "bin"), { recursive: true });
  fs.symlinkSync("/bin/ps", path.join(home, "bin", "ps"));
  // `read` is built in, and waits on the open stdin pipe until the kill.
  const child = spawn(claude, ["-c", "read _"]);
  try {
    await new Promise((resolve, reject) => child.on("spawn", resolve).on("error", reject));
    await fn(child.pid);
  } finally {
    child.kill();
  }
}

/** *id*'s session record under *root*, written when *record* is given. */
function session(root, id, record) {
  const file = path.join(root, ".werkmeister", "sessions", `${id}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (record) fs.writeFileSync(file, JSON.stringify({ ...record, at: new Date().toISOString() }));
  return file;
}

test("a workspace the session did not start in is never handed over", async () => {
  await withSandboxHome(async (home) => {
    const root = initWs(home, "bugfix", true);
    const nested = path.join(root, "code", "repo", "nested");
    for (const dir of [".werkmeister", "stages"])
      fs.cpSync(path.join(root, dir), path.join(nested, dir), { recursive: true });
    finishReproduce(nested);
    const r = await stopHook(home, root, { input: { cwd: nested } });
    assert.deepEqual(r.calls, []);
    assert.ok(!fs.existsSync(path.join(nested, ".werkmeister", "handover.json")));
  });
});

test("beside a live session that holds the workspace, a stop hands nothing over", async () => {
  await withSandboxHome(async (home) => {
    const root = initWs(home, "bugfix", true);
    finishReproduce(root);
    await withHarness(home, async (pid) => {
      session(root, "holder", { status: "busy", pid });
      for (const env of [{}, { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }]) {
        const r = await stopHook(home, root, { env });
        assert.deepEqual([r.calls, r.stdout], [[], ""]);
        assert.ok(!fs.existsSync(r.marker));
      }
    });
    assert.equal((await stopHook(home, root)).calls.length, 1, "with the holder gone, it does");
  });
});

test("a headless turn on an open session's id is left alone", async () => {
  await withSandboxHome(async (home) => {
    const root = initWs(home, "bugfix", true);
    finishReproduce(root);
    session(root, "old-session", { status: "idle" });
    const r = await stopHook(home, root, { env: { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" } });
    assert.equal(r.stdout, "");
    assert.ok(!fs.existsSync(r.marker));
  });
});

test("output with no settled status, or no recorded commit, is not a finished stage", async () => {
  await withSandboxHome(async (home) => {
    const root = initWs(home, "bugfix", true);
    finishReproduce(root);
    fs.writeFileSync(
      path.join(root, "stages/01_reproduce/output/repro.md"),
      "# Repro\n\nnotes so far\n",
    );
    assert.deepEqual((await stopHook(home, root)).calls, []);
    finishReproduce(root, "approved");
    fs.rmSync(path.join(root, ".werkmeister", "stage-done"), { recursive: true });
    assert.deepEqual((await stopHook(home, root)).calls, []);
    finishReproduce(root);
    assert.equal((await stopHook(home, root)).calls.length, 1);
  });
});

test("every contract before a build asks for the status the hook waits for", async () => {
  await withSandboxHome(async (home) => {
    for (const [workType, dir] of Object.entries(BEFORE_BUILD))
      assert.match(contract(initWs(home, workType, true), dir), /status: decided/, workType);
  });
});

test("a handed-over session, open or resumed, is read-only while the new one lives", async () => {
  await withSandboxHome(async (home) => {
    const root = initWs(home, "bugfix", true);
    await withHarness(home, async (pid) => {
      session(root, "new-session", { status: "busy", pid });
      const file = session(root, "old-session", { status: "idle", handedOver: true });
      const edit = { input: { hook_event_name: "PreToolUse", tool_name: "Edit" } };
      assert.match((await stopHook(home, root, edit)).stdout, /"permissionDecision":"deny"/);
      await stopHook(home, root, { input: { hook_event_name: "SessionStart", source: "resume" } });
      assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).handedOver, undefined);
      assert.match((await stopHook(home, root, edit)).stdout, /"permissionDecision":"deny"/);
    });
  });
});

test("the model is passed on only when it reads as a model name", async () => {
  for (const [model, passed] of [
    ["claude-opus-5-6[1m]", true],
    ["--dangerously-skip-permissions", false],
  ])
    await withSandboxHome(async (home) => {
      const root = initWs(home, "bugfix", true);
      finishReproduce(root);
      fs.appendFileSync(path.join(root, ".werkmeister/workspace.yml"), `model: "${model}"\n`);
      const [call] = (await stopHook(home, root)).calls;
      if (passed) assert.match(call, /--model .*claude-opus-5-6\[1m\]/);
      else assert.doesNotMatch(call, /--model|dangerously/);
    });
});

test("a session opened beside the old one comes with how to reach it", async () => {
  await withSandboxHome(async (home) => {
    const root = initWs(home, "bugfix", true);
    finishReproduce(root);
    const { stdout } = await stopHook(home, root, { tmuxSession: "someone-else" });
    // Quoted: zsh reads a bare `=word` as a program's path.
    assert.match(JSON.parse(stdout).systemMessage, /tmux attach -t '=bugfix-ws'/);
  });
});

test("with no project folder said, nothing is handed over", async () => {
  await withSandboxHome(async (home) => {
    const root = initWs(home, "bugfix", true);
    finishReproduce(root);
    assert.deepEqual((await stopHook(home, root, { env: { CLAUDE_PROJECT_DIR: "" } })).calls, []);
    assert.equal((await stopHook(home, root)).calls.length, 1);
  });
});

test("an approved output settles the stage, and a padded model name is still passed on", async () => {
  await withSandboxHome(async (home) => {
    const root = initWs(home, "bugfix", true);
    finishReproduce(root, "approved");
    fs.appendFileSync(path.join(root, ".werkmeister/workspace.yml"), 'model: " opus "\n');
    const [call] = (await stopHook(home, root)).calls;
    assert.match(call, /--model .*opus/);
  });
});

test("a filled stage with no settled status line blocks the stop once, naming it", async () => {
  await withSandboxHome(async (home) => {
    const root = initWs(home, "bugfix", true);
    finishReproduce(root);
    fs.writeFileSync(
      path.join(root, "stages/01_reproduce/output/repro.md"),
      "# Repro\n\n**status:** decided\n",
    );
    const first = await stopHook(home, root);
    const out = JSON.parse(first.stdout);
    assert.equal(out.decision, "block");
    assert.match(out.reason, /01_reproduce.*status: decided/s);
    assert.deepEqual(first.calls, []);
    assert.ok(!fs.existsSync(first.marker), "the handover is not used up");
    const again = await stopHook(home, root, { input: { stop_hook_active: true } });
    assert.equal(again.stdout, "");
  });
});

test("the new session keeps the old one's permission mode, never its config folder", async () => {
  for (const [mode, flag] of [
    ["auto", /--permission-mode .*auto/],
    // "default" is named, or a wider `defaultMode` in the settings would apply.
    ["default", /--permission-mode .*manual/],
    ["auto; rm", null],
  ])
    await withSandboxHome(async (home) => {
      const root = initWs(home, "bugfix", true);
      finishReproduce(root);
      const [call] = (
        await stopHook(home, root, {
          env: { CLAUDE_CONFIG_DIR: home },
          input: { permission_mode: mode },
        })
      ).calls;
      assert.doesNotMatch(call, /CLAUDE_CONFIG_DIR/);
      if (flag) assert.match(call, flag);
      else assert.doesNotMatch(call, /--permission-mode/);
    });
});

test("the status line is asked for again only when the output has changed, whoever blocked first", async () => {
  await withSandboxHome(async (home) => {
    const root = initWs(home, "bugfix", true);
    finishReproduce(root);
    const out = path.join(root, "stages/01_reproduce/output/repro.md");
    const blocked = async (text) => {
      fs.writeFileSync(out, text);
      // Another Stop hook blocked this turn's end already.
      return (await stopHook(home, root, { input: { stop_hook_active: true } })).stdout !== "";
    };
    assert.equal(await blocked("notes\n"), true);
    assert.equal(await blocked("notes\n"), false);
    // No status line is read from a log, so a rewritten one is no new version.
    fs.writeFileSync(path.join(root, "stages/01_reproduce/output/run.log"), "more\n");
    assert.equal(await blocked("notes\n"), false);
    assert.equal(await blocked("**status:** decided\n"), true);
  });
});

test("once the one handover is used up, no status line is asked for", async () => {
  await withSandboxHome(async (home) => {
    const root = initWs(home, "bugfix", true);
    finishReproduce(root);
    fs.writeFileSync(path.join(root, "stages/01_reproduce/output/repro.md"), "notes\n");
    fs.writeFileSync(path.join(root, ".werkmeister/handover.json"), "{}");
    assert.equal((await stopHook(home, root)).stdout, "");
  });
});

test("a proposed item in any output before the build keeps the build closed", async () => {
  await withSandboxHome(async (home) => {
    const root = initWs(home, "bugfix", true);
    finishReproduce(root);
    const second = path.join(root, "stages/01_reproduce/output/questions.md");
    fs.writeFileSync(second, "status: proposed\n");
    const r = await stopHook(home, root);
    assert.deepEqual([r.calls, r.stdout], [[], ""]);
    fs.writeFileSync(second, "status: decided\n");
    assert.equal((await stopHook(home, root)).calls.length, 1);
  });
});

test("VS Code on a Mac says the new window doesn't keep the permission mode", async () => {
  for (const [mode, said] of [
    ["auto", "auto"],
    ["default", "manual"],
  ])
    await withSandboxHome(async (home) => {
      const root = initWs(home, "bugfix", true);
      finishReproduce(root);
      fs.mkdirSync(path.join(home, "bin"), { recursive: true });
      fs.writeFileSync(path.join(home, "bin", "open"), "#!/bin/bash\n", { mode: 0o755 });
      const { stdout } = await stopHook(home, root, {
        platform: "darwin",
        tmuxSession: "someone-else",
        env: { WERKMEISTER_LAUNCHER: "vscode" },
        input: { permission_mode: mode },
      });
      assert.match(
        JSON.parse(stdout).systemMessage,
        new RegExp(`VS Code .*permission mode \\(${said}\\)`),
      );
    });
});

test("a handed-over session writes again once no other session is left", async () => {
  await withSandboxHome(async (home) => {
    const root = initWs(home, "bugfix", true);
    session(root, "old-session", { status: "idle", handedOver: true });
    const input = { hook_event_name: "PreToolUse", tool_name: "Edit" };
    assert.equal((await stopHook(home, root, { input })).stdout, "");
  });
});

test("a subagent's stop and another harness's workspace hand nothing over", async () => {
  await withSandboxHome(async (home) => {
    const root = initWs(home, "bugfix", true);
    finishReproduce(root);
    assert.deepEqual((await stopHook(home, root, { input: { agent_id: "a1" } })).calls, []);
    fs.appendFileSync(path.join(root, ".werkmeister/workspace.yml"), "harness: codex\n");
    assert.deepEqual((await stopHook(home, root)).calls, []);
  });
});
