// SW-1440: every stages/*/output/pr-*.md was read as a PR file, so a helper such as a PR body
// (pr-app-body.md) became a PR file for a repo `app-body`, or broke pr status, pr open and pr adopt
// with "PR file needs YAML frontmatter", and check-in read the workspace as still working.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { lifecycleOf, readPrFiles } from "../dist/pr_state.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { proposedGates } from "../dist/sandbox.js";
import { clean, icmWorkspace, prFile } from "./gate-helpers.mjs";

const out = (ws) => path.join(ws, "stages", "03_propose", "output");
const HELPERS = {
  "pr-app-body.md":
    "# feat: the title\n\nstatus: draft\n\nThe body, written for a hand-opened PR.\n",
  "pr-app-notes.md": "---\ntitle: notes\nstatus: draft\n---\n# notes\n",
  // The keys count only in the frontmatter, never in body text.
  "pr-app-copy.md": "# feat: the title\n\nrepo: o/app\nbranch: me/ws\nstatus: draft\n",
};

test("a pr-*.md with no repo: or branch: in its frontmatter is skipped with a warning", async () => {
  const ws = icmWorkspace({ files: { app: prFile({ status: "draft" }) } });
  try {
    for (const [name, text] of Object.entries(HELPERS))
      fs.writeFileSync(path.join(out(ws), name), text);
    const reporter = collectingReporter();
    // pr status, pr open and pr adopt all read the PR files through readPrFiles.
    const files = await withReporter(reporter, async () => readPrFiles(ws));
    assert.deepEqual(
      files.map((f) => f.stem),
      ["app"],
    );
    for (const name of Object.keys(HELPERS)) {
      // The warning names the cause: no frontmatter at all, or frontmatter without the keys.
      const why = HELPERS[name].startsWith("---")
        ? "no repo:, branch: or adopted: in its frontmatter"
        : "no frontmatter";
      assert.match(
        reporter.text(),
        new RegExp(
          `${name}: ${why}, so it is not read as a PR file\\. If it is one, add repo: and branch:`,
        ),
      );
    }
    // check-in: the lifecycle still sees the real PR file, and no helper is a draft gate.
    assert.deepEqual(
      lifecycleOf(ws).prs.map((p) => p.stem),
      ["app"],
    );
    assert.deepEqual(await proposedGates(ws), ["stages/03_propose/output/pr-app.md"]);
  } finally {
    clean(ws);
  }
});

test("repo:, branch: or adopted: alone, quoted or not, still makes a pr-*.md a PR file", async () => {
  const ws = icmWorkspace({ files: { app: prFile() } });
  try {
    fs.writeFileSync(
      path.join(out(ws), "pr-app-x.md"),
      "---\nworktree: app\nrepo: o/app\n---\n# t\n",
    );
    fs.writeFileSync(
      path.join(out(ws), "pr-app-y.md"),
      "---\nworktree: app\nbranch: b\n---\n# t\n",
    );
    // `pr adopt --no-pr` writes status, reason and adopted only.
    fs.writeFileSync(
      path.join(out(ws), "pr-app-z.md"),
      "---\nworktree: app\nstatus: closed\nreason: on main\nadopted: true\n---\n# t\n",
    );
    // A quoted key is the same key to YAML.
    fs.writeFileSync(
      path.join(out(ws), "pr-app-q.md"),
      `---\nworktree: app\n"repo": o/app\n'branch': b\n---\n# t\n`,
    );
    // So is an indented one.
    fs.writeFileSync(
      path.join(out(ws), "pr-app-i.md"),
      "---\n  worktree: app\n  repo: o/app\n  branch: b\n---\n# t\n",
    );
    assert.deepEqual(
      readPrFiles(ws).map((f) => f.stem),
      ["app-i", "app-q", "app-x", "app-y", "app-z", "app"],
    );
  } finally {
    clean(ws);
  }
});

test("frontmatter that is unclosed or not YAML still fails loudly, keys or not", () => {
  for (const text of [
    "---\nrepo: o/app\nbranch: me/ws\n# feat: no closing line\n",
    "---\ntitle: @x\n---\n# t\n",
  ]) {
    const ws = icmWorkspace({ files: { app: text } });
    try {
      assert.throws(() => readPrFiles(ws), /pr-app\.md: PR file needs YAML frontmatter/, text);
    } finally {
      clean(ws);
    }
  }
});

test("a PR file that starts with a BOM is still a PR file: it fails to parse, as before", () => {
  const ws = icmWorkspace({ files: { app: `﻿${prFile()}` } });
  try {
    assert.throws(() => readPrFiles(ws), /pr-app\.md: PR file needs YAML frontmatter/);
  } finally {
    clean(ws);
  }
});

test("a helper pr-*.md that is a proposed gate is still reported as one", async () => {
  const ws = icmWorkspace({ files: { app: prFile({ status: "approved" }) } });
  try {
    fs.writeFileSync(path.join(out(ws), "pr-app-plan.md"), "# plan\n\nstatus: proposed\n");
    assert.deepEqual(await proposedGates(ws), ["stages/03_propose/output/pr-app-plan.md"]);
  } finally {
    clean(ws);
  }
});
