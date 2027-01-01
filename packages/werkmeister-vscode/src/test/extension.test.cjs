/**
 * The checks that need a running extension host. Everything that can be decided
 * from the manifest or from pure data lives in the `node --test` files instead.
 *
 * The commands are invoked directly with a hand-built node, which is all
 * `pickWorkspace()` needs. The cards, which the review suite brings on screen,
 * find no daemon: .vscode-test.mjs points them at a dead address.
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vscode = require("vscode");

const manifest = require("../../package.json");

/** A directory that stands in for a workspace, plus an executable no-op `sandbox`. */
function fixture(name) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sandbox-vsce-"));
  const workspace = path.join(root, name);
  fs.mkdirSync(workspace);
  const bin = path.join(root, "sandbox");
  fs.writeFileSync(bin, "#!/bin/sh\nexit 0\n");
  fs.chmodSync(bin, 0o755);
  return { workspace, bin };
}

/** The node shape a tree click passes; only these fields are read. */
const wsNode = (workspace) => ({ workspace: { name: path.basename(workspace), path: workspace } });

suite("Sandbox Workspaces", () => {
  suiteSetup(async () => {
    const extension = vscode.extensions.all.find((e) => e.packageJSON.name === manifest.name);
    assert.ok(extension, "the extension under development is not loaded");
    await extension.activate();
  });

  teardown(() => {
    for (const term of vscode.window.terminals) term.dispose();
  });

  // A command declared but never registered fails only when someone clicks it,
  // and the failure is a bare "command not found" notification.
  test("every declared command is registered", async () => {
    const registered = new Set(await vscode.commands.getCommands(true));
    const missing = manifest.contributes.commands
      .map((c) => c.command)
      .filter((id) => !registered.has(id));
    assert.deepEqual(missing, []);
  });

  // SW-979: one-shot commands are tasks sharing one panel, whatever their cwd; no terminal per workspace.
  test("lifecycle commands on three workspaces leave at most one task terminal, each exit code reported", async () => {
    // Tests share the extension host's process, so this is the same `process.env`
    // resolveSandboxBin() reads — no fake checkout or settings write needed.
    const { bin } = fixture("unused");
    process.env.WERKMEISTER_BIN = bin;
    const ended = [];
    const sub = vscode.tasks.onDidEndTaskProcess((e) => ended.push(e.exitCode));
    try {
      for (const name of ["ws-a", "ws-b", "ws-c"])
        for (const action of ["up", "stop", "restart"]) {
          const n = ended.length;
          await vscode.commands.executeCommand(
            `sandbox.${action}`,
            wsNode(fixture(name).workspace),
          );
          await waitFor(() => ended.length > n);
        }
    } finally {
      sub.dispose();
    }
    assert.deepEqual(ended, Array(9).fill(0));
    const own = vscode.window.terminals.filter((t) => /werkmeister/.test(t.name));
    assert.ok(own.length <= 1, `task terminals: ${own.map((t) => t.name).join(", ")}`);
  });

  // A failing command reports its exit code, which is what brings its panel forward. Whether the
  // panel is in front no API reports (activeTerminal is the task's either way): MANUAL-CHECKLIST 14.
  test("a failing lifecycle task ends with its exit code", async () => {
    const { workspace, bin } = fixture("ws-fail");
    fs.writeFileSync(bin, "#!/bin/sh\necho boom >&2\nexit 3\n");
    process.env.WERKMEISTER_BIN = bin;
    const ended = [];
    const sub = vscode.tasks.onDidEndTaskProcess((e) => ended.push(e.exitCode));
    try {
      await vscode.commands.executeCommand("sandbox.stop", wsNode(workspace));
      await waitFor(() => ended.length > 0);
    } finally {
      sub.dispose();
    }
    assert.deepEqual(ended, [3]);
  });

  // ⚡ Connect infra is view-wide (SW-55): no workspace cwd to name its terminal after.
  test("Connect infra runs `werkmeister infra connect` in a terminal named for it", async () => {
    process.env.WERKMEISTER_BIN = fixture("unused").bin;

    await vscode.commands.executeCommand("sandbox.connect");
    assert.deepEqual(
      vscode.window.terminals.map((t) => t.name),
      ["werkmeister infra connect"],
    );
  });

  // From ~ the wizard's feature and task defaults were the username (SW-51).
  test("New Workspace runs the wizard from the workspaces root, creating it", async () => {
    process.env.WERKMEISTER_BIN = fixture("unused").bin;
    const root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sandbox-vsce-")), "workspaces");
    // The YAML outranks the env var, so point it at nothing.
    process.env.WERKMEISTER_CONFIG_FILE = "/nonexistent/config.yaml";
    process.env.WERKMEISTER_WORKSPACES_ROOT = root;

    await vscode.commands.executeCommand("sandbox.newWorkspace");
    assert.deepEqual(
      vscode.window.terminals.map((t) => [t.name, t.creationOptions.cwd]),
      [["werkmeister workspace", root]],
    );
    assert.ok(fs.statSync(root).isDirectory());
  });

  // sandbox.configure is a passthrough to a built-in, so what can break is the
  // passthrough: a renamed built-in or a typo'd id, which registration alone
  // would not catch. The `sandbox.` filter it passes is not readable back
  // through the API — checklist 10 still eyeballs that half.
  test("Configure opens the settings editor", async () => {
    await vscode.commands.executeCommand("sandbox.configure");

    const opened = await waitFor(() => vscode.window.tabGroups.activeTabGroup.activeTab);
    assert.equal(opened?.label, "Settings");

    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });
});

// SW-1642: the review needs a real editor for its diffs, tabs and list; no folder is open here.
suite("Review commits", () => {
  let root;
  let shas;
  let ws;
  let review;
  const run = (id, ...args) => vscode.commands.executeCommand(`sandbox.${id}`, ...args);
  const tab = () => vscode.window.tabGroups.activeTabGroup.activeTab;
  const opened = async (label) => {
    assert.ok(await waitFor(() => tab()?.label === label), `${label}, not ${tab()?.label}`);
    return tab().input;
  };
  const text = async (uri) => (await vscode.workspace.openTextDocument(uri)).getText();
  /** A click on the card of the workspace at *dir*, as the page posts it. */
  const click = (cmd, dir, key) => review.click(cmd, wsNode(dir).workspace, key);
  /** How many files of each commit are ticked. */
  const ticked = (dir) => {
    const { repos, ticks } = review.cards().get(dir);
    return repos[0].commits.map((c) => c.files.filter((f) => ticks.has(f.changeId)).length);
  };

  suiteSetup(async () => {
    const { seedRepo } = await import("../../scripts/review-fixture.mjs");
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "review-")));
    ws = path.join(root, "ws");
    shas = seedRepo(path.join(ws, "code", "api"));
    process.env.WERKMEISTER_CONFIG_FILE = "/nonexistent/config.yaml";
    process.env.WERKMEISTER_WORKSPACES_ROOT = root;
    const extension = vscode.extensions.all.find((e) => e.packageJSON.name === manifest.name);
    ({ review } = await extension.activate());
  });

  // A diff still in front is where the next review would carry on from.
  setup(async () => {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await run("reviewCommits", wsNode(ws));
  });

  suiteTeardown(async () => {
    review.close(ws);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    fs.rmSync(root, { recursive: true, force: true });
  });

  test("steps through every file of every commit, each diff showing that commit's change", async () => {
    // With the cards hidden: drawing them costs CI time a step, and the ✓ test has them on screen.
    await vscode.commands.executeCommand("workbench.view.explorer");
    await run("reviewNextFile");
    const first = await opened("session.py (SW-1)");
    assert.match(await text(first.original), /return {'user': user}$/m);
    assert.match(await text(first.modified), /now\(\) \+ 3600/);

    await run("reviewNextFile");
    const added = await opened("expiry.md (SW-2)");
    assert.equal(await text(added.original), "");
    await run("reviewNextFile");
    // An image's tab names no file, so the next step rests on the last one opened.
    await opened("icon.png (SW-2)");
    await run("reviewNextFile");
    const renamed = await opened("sessions #é.md (SW-2)");
    assert.equal(renamed.original.path, "/docs/old name.md");
    assert.equal(await text(renamed.original), await text(renamed.modified));
    await run("reviewNextFile");
    const deleted = await opened("legacy.txt (SW-2)");
    assert.equal(await text(deleted.modified), "");

    await run("reviewNextFile");
    const last = await opened(`session.py (${shas[2].slice(0, 8)})`);
    assert.match(await text(last.modified), /^HOUR = 3600/);
    // The end: nothing opens past it, and back works.
    await run("reviewNextFile");
    await opened(`session.py (${shas[2].slice(0, 8)})`);
    await run("reviewPrevFile");
    await opened("legacy.txt (SW-2)");
    assert.equal(vscode.window.tabGroups.all.flatMap((g) => g.tabs).length, 1);
  });

  test("✓ and the checkboxes tick, ✓ opens the next file, and nothing can be written", async () => {
    await run("reviewNextFile");
    const { modified } = await opened("session.py (SW-1)");
    assert.deepEqual(ticked(ws), [0, 0, 0]);
    await run("reviewTickNext");
    await opened("expiry.md (SW-2)");
    assert.deepEqual(ticked(ws), [1, 0, 0]);

    const [first, second] = shas.map((sha) => `api/${sha}`);
    await click("review-tick", ws, second);
    assert.deepEqual(ticked(ws), [1, 4, 0]);
    await click("review-tick", ws, `${second}/docs/expiry.md`);
    await click("review-tick", ws, first);
    assert.deepEqual(ticked(ws), [0, 3, 0]);
    await click("review-tick", ws, second);
    assert.deepEqual(ticked(ws), [0, 4, 0]);
    await click("review-tick", ws, second);
    await click("review-tick", ws, "api/no such row");
    assert.deepEqual(ticked(ws), [0, 0, 0]);
    await assert.rejects(vscode.workspace.fs.writeFile(modified, Buffer.from("x")));
  });

  test("✓ and › do nothing on a diff that is not in the list", async () => {
    await run("reviewNextFile");
    await opened("session.py (SW-1)");
    await vscode.commands.executeCommand("workbench.action.keepEditor");
    const { seedRepo } = await import("../../scripts/review-fixture.mjs");
    const other = path.join(root, "other");
    seedRepo(path.join(other, "code", "api"));
    await run("reviewCommits", wsNode(other));
    const [repo] = review.cards().get(other).repos;
    await click("review-file", other, `api/${repo.commits[0].sha}/src/session.py`);
    assert.ok(await waitFor(() => vscode.window.tabGroups.activeTabGroup.tabs.length === 2));
    await vscode.commands.executeCommand("workbench.action.previousEditor");
    const old = () => tab()?.input?.modified?.query.includes(ws + "/");
    assert.ok(await waitFor(old));
    await run("reviewTickNext");
    await run("reviewNextFile");
    assert.ok(old());
    assert.deepEqual(ticked(other), [0, 0, 0]);
  });

  test("✓ and › do nothing on an image tab that is not the last file opened", async () => {
    await click("review-file", ws, `api/${shas[1]}/docs/icon.png`);
    await opened("icon.png (SW-2)");
    await vscode.commands.executeCommand("workbench.action.keepEditor");
    await click("review-file", ws, `api/${shas[1]}/docs/expiry.md`);
    await opened("expiry.md (SW-2)");
    await vscode.commands.executeCommand("workbench.action.previousEditor");
    await opened("icon.png (SW-2)");
    await run("reviewTickNext");
    await run("reviewNextFile");
    await opened("icon.png (SW-2)");
    assert.deepEqual(ticked(ws), [0, 0, 0]);
  });

  test("SW-1749: one review at a time, stepping unfolds the commit, and new commits reach the open review", async () => {
    const { commit, git, seedRepo } = await import("../../scripts/review-fixture.mjs");
    const card = (path) => review.cards().get(path);
    const third = path.join(root, "third");
    const dir = path.join(third, "code", "api");
    const [sha] = seedRepo(dir);
    assert.equal(card(ws).open, true);
    await click("review", third);
    assert.deepEqual([card(ws).open, card(third).open], [false, true]);
    assert.equal(card(third).openCommits.size, 0);
    // A click that reaches a review closed meanwhile does nothing, even with a row the open one has.
    await click("review-commit", ws, `api/${sha}`);
    assert.equal(card(third).openCommits.size, 0);

    await run("reviewNextFile");
    await opened("session.py (SW-1)");
    assert.equal(card(third).current, `api/${sha}/src/session.py`);
    assert.deepEqual([...card(third).openCommits], [`api/${sha}`]);

    await review.check([third]);
    commit(dir, "SW-4 later", { "later.txt": "later\n" });
    await review.check([third]);
    assert.equal(card(third).open, true);
    assert.equal(card(third).repos[0].commits.at(-1).subject, "SW-4 later");

    git(dir, "reset", "-q", "--hard", "HEAD~4");
    await review.check([third]);
    assert.equal(card(third).open, false);
    await click("review", third);
    assert.equal(card(third).open, false);
  });

  test("an address outside the workspaces root is not read", async () => {
    await run("reviewNextFile");
    const { modified } = await opened("session.py (SW-1)");
    const query = JSON.stringify({ ...JSON.parse(modified.query), dir: path.dirname(root) });
    await assert.rejects(vscode.workspace.fs.readFile(modified.with({ query })), {
      code: "FileNotFound",
    });
    assert.ok((await vscode.workspace.fs.readFile(modified)).length > 0);
  });
});

/** Poll `read` until it returns something truthy; the editor opens async. */
async function waitFor(read, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value || Date.now() > deadline) return value;
    await new Promise((r) => setTimeout(r, 50));
  }
}

/**
 * Write a `sandbox.*` setting and wait for the extension to have applied it to
 * `process.env`. The extension registered its `onDidChangeConfiguration`
 * listener at activation — before this one — so by the time this resolves,
 * `applySettingsToEnv()` has already run.
 */
async function setSetting(key, value) {
  const cfg = vscode.workspace.getConfiguration("sandbox");
  // An update that changes nothing fires no event; awaiting one would hang.
  if ((cfg.get(key) ?? "") === (value ?? "")) return;
  const applied = new Promise((resolve) => {
    const sub = vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration("sandbox")) return;
      sub.dispose();
      resolve();
    });
  });
  await cfg.update(key, value, vscode.ConfigurationTarget.Global);
  await applied;
}

async function clearSettings() {
  await setSetting("root", undefined);
  await setSetting("binPath", undefined);
}

/**
 * The documented tier order: setting > SANDBOX_* env > ~/.sandbox/config.yaml.
 * The harness launches the host with WERKMEISTER_ROOT set and WERKMEISTER_BIN unset
 * (.vscode-test.mjs), standing in for the shell-launched editor this used to
 * take a quit-and-relaunch to check by hand (the retired checklist step 22).
 */
suite("Sandbox settings", () => {
  let inherited;

  suiteSetup(async () => {
    // Settings are written to the test instance's user-data dir and outlive the
    // run, so a crashed run can leave one behind.
    await clearSettings();
    inherited = process.env.WERKMEISTER_ROOT;
    assert.ok(inherited, "the host must launch with WERKMEISTER_ROOT set — see .vscode-test.mjs");
  });

  suiteTeardown(clearSettings);

  test("a setting overrides the inherited env, and clearing it restores it", async () => {
    await setSetting("root", "/tmp/sandbox-setting-wins");
    assert.equal(process.env.WERKMEISTER_ROOT, "/tmp/sandbox-setting-wins");

    // b175d8b: clearing used to delete the variable, silently dropping a
    // shell-launched window from the inherited checkout to whatever
    // ~/.sandbox/config.yaml named — the wrong-checkout bug.
    await setSetting("root", undefined);
    assert.equal(process.env.WERKMEISTER_ROOT, inherited);
  });

  test("clearing a setting with nothing inherited deletes the variable", async () => {
    await setSetting("binPath", "/tmp/sandbox-bin-wins");
    assert.equal(process.env.WERKMEISTER_BIN, "/tmp/sandbox-bin-wins");

    await setSetting("binPath", undefined);
    assert.equal(process.env.WERKMEISTER_BIN, undefined);
  });
});
