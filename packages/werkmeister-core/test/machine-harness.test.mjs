// SW-1539: `harness:` in config.yaml picks the agent CLI for calls with no workspace (refine, the
// issue form, PR reconcile). Claude stays the default, and a workspace's own `harness:` still wins.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { check, load } from "../dist/global_config.js";
import { harness } from "../dist/harness/index.js";
import { harnessFor } from "../dist/harness/layout.js";
import { isReconcileDir } from "../dist/harness/sessions.js";
import { HARNESS_IDS } from "../dist/harness/types.js";
import { withReporter } from "../dist/reporter.js";
import { fetchIssueFormData, refinePrompt } from "../dist/sandbox.js";
import { withFakeGh, withSandboxHome } from "./fixtures.mjs";

// Fixture mode takes *_BIN as given, so a missing fake never falls back to a real CLI.
process.env.WERKMEISTER_FIXTURE = "1";
process.env.CLAUDE_BIN = "/nonexistent/claude";

const withHarness = (value, fn, more = "") =>
  withSandboxHome(fn, { config: `${value ? `harness: ${value}\n` : ""}${more}` });

/** *fn*'s result and the warnings it printed. */
async function warnings(fn) {
  const seen = [];
  const emit = (e) => e.level === "warn" && seen.push(e.msg);
  return [await withReporter({ emit, passthrough: false }, async () => fn()), seen];
}

function workspace(home, harnessId) {
  const ws = path.join(home, "ws");
  fs.mkdirSync(path.join(ws, ".werkmeister"), { recursive: true });
  fs.writeFileSync(
    path.join(ws, ".werkmeister", "workspace.yml"),
    `feature: ws\n${harnessId ? `harness: ${harnessId}\n` : ""}`,
  );
  return ws;
}

async function withCodex(bin, fn) {
  process.env.CODEX_BIN = bin;
  try {
    return await fn();
  } finally {
    delete process.env.CODEX_BIN;
  }
}

test("with no setting, the machine's harness is Claude", () =>
  withHarness(null, () => assert.equal(harness().id, "claude")));

for (const id of HARNESS_IDS) {
  test(`harness: ${id} picks its adapter`, () =>
    // A generic MCP client has no adapter of its own.
    withHarness(id, () => assert.equal(harness().id, id === "mcp" ? "claude" : id)));
}

test("an unknown id warns, uses Claude and is a config problem; a valid one is neither", async () => {
  const problem = "harness 'codx' is not one of: claude, mcp, codex, opencode, cursor";
  await withHarness("codx", async () => {
    const [adapter, warned] = await warnings(() => harness());
    assert.equal(adapter.id, "claude");
    assert.equal(warned.length, 1);
    assert.ok(warned[0].startsWith(problem), warned[0]);
    assert.ok(check(load()).includes(problem));
  });
  await withHarness("codex", async () => {
    assert.deepEqual((await warnings(() => harness()))[1], []);
    assert.deepEqual(
      check(load()).filter((p) => p.startsWith("harness")),
      [],
    );
  });
});

test("a workspace's own harness wins, and one without the field is still Claude", () =>
  withHarness("codex", (home) => {
    assert.equal(harnessFor(workspace(home, "opencode")).id, "opencode");
    assert.equal(harnessFor(workspace(home, null)).id, "claude");
  }));

test("a PR-reconcile folder is read by the machine's harness, and follows a change to it", () =>
  withHarness("codex", (home) => {
    const dir = path.join(home, "reconcile", "app-12");
    fs.mkdirSync(dir, { recursive: true });
    assert.equal(harnessFor(dir).id, "codex");
    fs.writeFileSync(path.join(home, "config.yaml"), "version: 1\nharness: opencode\n");
    assert.equal(harnessFor(dir).id, "opencode");
  }));

// The chat holds a PR author's text, and only Codex's headless form can leave the user's own config out.
test("a PR-reconcile chat opens in a terminal on Claude only, with writing and commands blocked", async () => {
  const rec = (home) => path.join(home, "reconcile", "app-12");
  await withHarness(null, (home) => {
    const { resumeCommand } = harnessFor(rec(home));
    const blocked =
      "claude --strict-mcp-config --disallowedTools=Bash,Edit,Write,NotebookEdit --permission-mode acceptEdits";
    assert.equal(resumeCommand("s1", null), `${blocked} --resume s1`);
    // The prompt is not taken as one more denied tool.
    assert.equal(resumeCommand(null, null, "go on"), `${blocked} 'go on'`);
    assert.equal(harnessFor(workspace(home, null)).resumeCommand("s1", null), "claude --resume s1");
  });
  for (const id of ["codex", "opencode", "cursor"])
    await withHarness(id, (home) => {
      assert.throws(() => harnessFor(rec(home)).resumeCommand("s1", null), {
        name: "WorkspaceError",
        message: `A PR-reconcile chat can't be opened in a terminal on ${id}.`,
      });
      assert.doesNotThrow(() => harnessFor(workspace(home, id)).resumeCommand("s1", null));
    });
});

test("only folders inside reconcile/ are reconcile folders, with a relative config path too", () =>
  withHarness("codex", (home) => {
    const dir = path.join(home, "reconcile", "app-12");
    assert.equal(isReconcileDir(dir), true);
    assert.equal(isReconcileDir(path.join(home, "reconcile-old", "x")), false);
    const was = process.env.WERKMEISTER_CONFIG_FILE;
    process.env.WERKMEISTER_CONFIG_FILE = path.relative(
      process.cwd(),
      path.join(home, "config.yaml"),
    );
    try {
      assert.equal(isReconcileDir(dir), true);
    } finally {
      process.env.WERKMEISTER_CONFIG_FILE = was;
    }
  }));

test("harness: codex refines through codex, with no Claude on the machine", () =>
  withHarness("codex", async (home) => {
    const bin = path.join(home, "codex");
    fs.writeFileSync(
      bin,
      `#!/bin/sh
cat > /dev/null
while [ $# -gt 0 ]; do [ "$1" = -o ] && out=$2; shift; done
echo '{"result":"refined by codex"}' > "$out"
`,
      { mode: 0o755 },
    );
    assert.equal(await withCodex(bin, () => refinePrompt("add ratings", "")), "refined by codex");
  }));

const ISSUE = {
  title: "Rate limit the API",
  state: "OPEN",
  body: "Cap it.",
  url: "https://github.com/o/r/issues/5",
  labels: [],
  assignees: [],
  comments: [],
};
for (const [why, id] of [
  ["the setting is unknown", "codx"],
  ["the harness's CLI is missing", "codex"],
]) {
  test(`fetchIssueFormData keeps the issue's fields when ${why}`, () =>
    withHarness(
      id,
      () =>
        withFakeGh({ issue: ISSUE }, () =>
          withCodex("/nonexistent/codex", async () =>
            assert.deepEqual(await fetchIssueFormData("o/r#5"), {
              issue_id: "o/r#5",
              task: ISSUE.title,
            }),
          ),
        ),
      "projects:\n  gh: { tracker: { id: github } }\n",
    ));
}
