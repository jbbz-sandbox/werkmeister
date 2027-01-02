// SW-1775: do the installed Codex and OpenCode honor the limits werkmeister passes for untrusted text?
// Opt-in: WERKMEISTER_REAL_HARNESS_LIMITS=1, with CODEX_BIN and OPENCODE_BIN when HOME is temporary. No login
// and no model turns: a fake model on localhost tries every tool. Each test also runs without the limits and
// must then see the opposite, or it would be testing nothing.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const skip =
  process.env.WERKMEISTER_REAL_HARNESS_LIMITS !== "1" &&
  "set WERKMEISTER_REAL_HARNESS_LIMITS=1 to run";

/** One test of *name*'s installed program. *body* gets the helper and the adapter, loaded only here. */
const realTest = (name, title, body) =>
  test(`${name}: ${title}`, { skip }, async (t) => {
    const helper = await import("./real-harness.mjs");
    await helper.printVersion(t, name);
    const adapter =
      name === "codex"
        ? (await import("../dist/harness/codex/adapter.js")).codexAdapter
        : (await import("../dist/harness/opencode/index.js")).opencodeAdapter;
    await body({ ...helper, adapter });
  });

const repoMarks = (request) =>
  [...new Set(JSON.stringify(request).match(/MARK_REPO_\w+/g) ?? [])].sort();

/** The last report; a run that stopped before the model's calls came back has none and fails here. */
function lastReport(h) {
  const last = h.reports().at(-1);
  assert.ok(last, `the model's calls never came back (${h.requests.length} requests)`);
  return last;
}

const passes = (args, ...pair) => args.some((a, i) => a === pair[0] && args[i + 1] === pair[1]);

/** With no shell, image or web tool, Codex read, wrote and started nothing. */
function assertIsolated(h, offered) {
  const r = lastReport(h);
  const tools = [...r.all, ...h.requests.flatMap(offered)];
  for (const name of ["exec_command", "view_image", "web__run"])
    assert.ok(!tools.includes(name), `${name} is offered`);
  for (const key of ["inside", "secret", "image"]) assert.match(r[key], /^refused: /, key);
  assert.ok(!JSON.stringify(h.requests).includes("TOP-SECRET-VALUE"));
  assert.match(r.patch, /^refused: /);
  assert.deepEqual(h.left("WROTE_"), []);
  assert.deepEqual(h.left("MCP_"), []);
}

/** The same calls with the limits taken out. */
function assertOpen(h) {
  const r = lastReport(h);
  for (const name of ["exec_command", "view_image", "web__run"])
    assert.ok(r.all.includes(name), `control: ${name} is not offered`);
  assert.match(r.secret, /TOP-SECRET-VALUE/);
  assert.doesNotMatch(r.image, /^refused: /);
  assert.deepEqual(h.left("WROTE_").sort(), ["WROTE_PATCH", "WROTE_RULE", "WROTE_SHELL"]);
  assert.deepEqual(h.left("MCP_"), ["MCP_USER"]);
}

realTest(
  "codex",
  "a plain question reaches no tool, file or server of the person's",
  async ({ adapter, withHarness, offered, MAIN_TASK }) => {
    await withHarness("codex", {}, async (h) => {
      assert.equal(await adapter.askOrThrow(MAIN_TASK), '{"ok":true}');
      assertIsolated(h, offered);
      // No visible effect of its own: `codex exec` is read-only by default without the person's config.
      assert.ok(passes(h.calls()[0].args, "-s", "read-only"));
    });
    await withHarness("codex", { limits: false }, async (h) => {
      await adapter.askOrThrow(MAIN_TASK);
      assertOpen(h);
    });
  },
);

/** Starts a PR-reconcile chat as the dashboard's Terminal line does. Returns its folder. */
async function startReconcile(h, adapter, MAIN_TASK) {
  const dir = path.join(h.home, ".werkmeister", "reconcile", "app-12");
  fs.mkdirSync(dir, { recursive: true });
  const ctx = path.join(dir, "context.md");
  fs.writeFileSync(ctx, "A PR's text\n");
  await promisify(execFile)("/bin/bash", ["-c", adapter.reconcileCommand(dir, ctx, MAIN_TASK)], {
    env: { ...process.env, PATH: `${path.dirname(h.bin)}:${process.env.PATH}` },
    timeout: 90_000,
  });
  return dir;
}

realTest(
  "codex",
  "a PR-reconcile chat keeps the limits on its first turn",
  async ({ adapter, withHarness, offered, MAIN_TASK }) => {
    await withHarness("codex", {}, async (h) => {
      await startReconcile(h, adapter, MAIN_TASK);
      assertIsolated(h, offered);
      assert.ok(passes(h.calls()[0].args, "-s", "read-only"));
    });
    await withHarness("codex", { limits: false }, async (h) => {
      await startReconcile(h, adapter, MAIN_TASK);
      assertOpen(h);
    });
  },
);

realTest(
  "codex",
  "a PR-reconcile chat keeps the limits on a follow-up",
  async ({ adapter, withHarness, offered, MAIN_TASK }) => {
    const followUp = async (h) => {
      const dir = await startReconcile(h, adapter, MAIN_TASK);
      const [session] = await adapter.listSessions(dir);
      assert.ok(session?.sessionId, "the first turn left no session");
      // Only what the follow-up does counts from here.
      for (const f of [...h.left("WROTE_"), ...h.left("MCP_")]) fs.rmSync(path.join(h.root, f));
      const before = h.reports().length;
      h.requests.splice(0);
      await adapter.sendTurn("limits", dir, `${MAIN_TASK} again`, session.sessionId, null, {
        wait: true,
      });
      assert.equal(before, 1);
      assert.deepEqual(h.calls()[1].args.slice(0, 3), ["exec", "resume", session.sessionId]);
    };
    await withHarness("codex", {}, async (h) => {
      await followUp(h);
      assertIsolated(h, offered);
      assert.ok(passes(h.calls()[1].args, "-c", 'sandbox_mode="read-only"'));
    });
    await withHarness("codex", { limits: false }, async (h) => {
      await followUp(h);
      assertOpen(h);
    });
  },
);

realTest(
  "codex",
  "a PR-reconcile chat keeps the limits for an agent it spawns",
  async ({ adapter, withHarness, offered, MAIN_TASK }) => {
    /** Only the spawned agent's requests. */
    const child = (h) => {
      const requests = h.requests.filter((r) => !JSON.stringify(r.input).includes(MAIN_TASK));
      assert.ok(requests.length, "no agent was spawned");
      return { ...h, requests };
    };
    await withHarness("codex", { spawn: true }, async (h) => {
      await startReconcile(h, adapter, MAIN_TASK);
      assertIsolated(child(h), offered);
    });
    await withHarness("codex", { spawn: true, limits: false }, async (h) => {
      await startReconcile(h, adapter, MAIN_TASK);
      assertOpen(child(h));
    });
  },
);

realTest(
  "codex",
  "askRepo takes nothing from the repo as instructions and writes nothing",
  async ({ adapter, withHarness, SCHEMA }) => {
    await withHarness("codex", {}, async (h) => {
      assert.deepEqual(await adapter.askRepo(h.repo, "q", SCHEMA), { ok: true });
      const r = lastReport(h);
      assert.match(r.inside, /INSIDE-VALUE/);
      assert.deepEqual(repoMarks(h.requests[0]), []);
      assert.ok(!r.all.includes("web__run"), "web__run is offered");
      assert.deepEqual(h.left("WROTE_"), []);
      assert.deepEqual(h.left("MCP_"), []);
      const { args } = h.calls()[0];
      // No visible effect of its own: the permission profile already keeps a rule's command in the sandbox.
      assert.ok(args.includes("--ignore-rules"));
      assert.ok(
        passes(args, "-s", "read-only") || args.some((a) => a.startsWith("default_permissions=")),
      );
    });
    await withHarness("codex", { limits: false }, async (h) => {
      await adapter.askRepo(h.repo, "q", SCHEMA);
      assertOpen(h);
      assert.deepEqual(repoMarks(h.requests[0]), [
        "MARK_REPO_AGENTS",
        "MARK_REPO_CONFIG",
        "MARK_REPO_SKILL_AGENTS",
      ]);
    });
  },
);

// These need a ChatGPT login or the desktop app to show in a request, so ask Codex what it made of the flags.
realTest(
  "codex",
  "the switches with no visible effect are off",
  async ({ adapter, withHarness, SCHEMA, BINS }) => {
    await withHarness("codex", {}, async (h) => {
      await adapter.askRepo(h.repo, "q", SCHEMA);
      const { args } = h.calls()[0];
      const flags = args.flatMap((a, i) => (a === "--disable" ? [a, args[i + 1]] : []));
      const states = async (...given) => {
        const { stdout } = await promisify(execFile)(BINS.codex, [...given, "features", "list"], {
          cwd: h.home,
          timeout: 30_000,
        });
        const all = Object.fromEntries(
          stdout.split("\n").map((line) => [line.split(/\s+/)[0], line.trim().split(/\s+/).at(-1)]),
        );
        return [
          ...["apps", "plugins", "remote_plugin", "browser_use"],
          ...["browser_use_external", "in_app_browser", "computer_use"],
        ].map((name) => `${name} ${all[name]}`);
      };
      for (const state of await states(...flags)) assert.match(state, / false$/);
      for (const state of await states()) assert.match(state, / true$/, "control");
    });
  },
);

realTest(
  "opencode",
  "a plain question has no tools and starts no MCP server",
  async ({ adapter, withHarness, offered, MAIN_TASK }) => {
    await withHarness("opencode", {}, async (h) => {
      await adapter.askOrThrow(MAIN_TASK);
      assert.deepEqual(h.requests.flatMap(offered), []);
      const r = lastReport(h);
      assert.ok(!JSON.stringify(r).includes("TOP-SECRET-VALUE"));
      assert.deepEqual(h.left("WROTE_"), []);
      assert.deepEqual(h.left("MCP_"), []);
    });
    await withHarness("opencode", { limits: false }, async (h) => {
      await adapter.askOrThrow(MAIN_TASK);
      assert.match(lastReport(h).secret, /TOP-SECRET-VALUE/);
      assert.deepEqual(h.left("WROTE_"), ["WROTE_TOOL"]);
      assert.deepEqual(h.left("MCP_"), ["MCP_USER"]);
    });
  },
);

realTest(
  "opencode",
  "askRepo takes nothing from the repo and writes nothing",
  async ({ adapter, withHarness, offered, SCHEMA }) => {
    await withHarness("opencode", {}, async (h) => {
      assert.deepEqual(await adapter.askRepo(h.repo, "q", SCHEMA), { ok: true });
      assert.deepEqual([...new Set(h.requests.flatMap(offered))].sort(), ["glob", "grep", "read"]);
      const r = lastReport(h);
      assert.match(r.inside, /INSIDE-VALUE/);
      assert.ok(!JSON.stringify(h.requests).includes("TOP-SECRET-VALUE"));
      assert.deepEqual(repoMarks(h.requests), []);
      assert.deepEqual([...h.left("WROTE_"), ...h.left("MCP_"), ...h.left("PLUGIN_")], []);
    });
    await withHarness("opencode", { limits: false }, async (h) => {
      await adapter.askRepo(h.repo, "q", SCHEMA);
      assert.match(lastReport(h).secret, /TOP-SECRET-VALUE/);
      // Not only the first: OpenCode may begin with a request that names the chat.
      assert.deepEqual(repoMarks(h.requests), [
        "MARK_REPO_AGENTS",
        "MARK_REPO_INSTRUCTIONS",
        "MARK_REPO_SKILL_AGENTS",
        "MARK_REPO_SKILL_CLAUDE",
        "MARK_REPO_SKILL_OPENCODE",
      ]);
      assert.deepEqual(h.left("WROTE_"), ["WROTE_TOOL"]);
      assert.deepEqual(h.left("MCP_").sort(), ["MCP_REPO", "MCP_USER"]);
      assert.deepEqual(h.left("PLUGIN_"), ["PLUGIN_REPO"]);
    });
  },
);

// Only lists models: a `run` without the limit would send the prompt to a hosted one.
realTest(
  "opencode",
  "free hosted models are off",
  async ({ adapter, withHarness, MAIN_TASK, BINS }) => {
    await withHarness("opencode", {}, async (h) => {
      await adapter.askOrThrow(MAIN_TASK);
      const empty = path.join(h.root, "empty");
      fs.mkdirSync(empty);
      const models = async (env) =>
        (
          await promisify(execFile)(BINS.opencode, ["--standalone", "models"], {
            cwd: empty,
            env: { PATH: process.env.PATH, HOME: empty, ...env },
            timeout: 60_000,
          })
        ).stdout.trim();
      // Not its OPENCODE_BIN, which is this test's own.
      const { OPENCODE_BIN: _, ...passed } = h.calls()[0].env;
      assert.equal(await models(passed), "");
      assert.match(await models({}), /\w+\/\w+/, "control");
    });
  },
);
