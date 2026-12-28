// SW-1635: with-fixture-workspace refuses to read the files on WORKSPACE_TOKEN_FILES, so a harness that writes
// the workspace token to a file missing from it would let a pre-approved run print the token.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { HARNESS_IDS } from "../dist/harness/index.js";
import { collectingReporter, withReporter } from "../dist/reporter.js";
import { initWorkspace } from "../dist/workspace_init.js";
import { WORKSPACE_TOKEN_FILES, workspaceTokenFile } from "../dist/workspace_token.js";
import { pinWerkmeisterRoot, withFixtureWorkspace } from "./fixtures.mjs";

pinWerkmeisterRoot();

const listed = Object.values(WORKSPACE_TOKEN_FILES);

/** The files under *dir* that hold *text*, relative to it; a `.git` too, since init could commit one. */
const holding = (dir, text) =>
  fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath, e.name))
    .filter((file) => fs.readFileSync(file).includes(text))
    .map((file) => path.relative(dir, file));

for (const harness of HARNESS_IDS)
  test(`init --harness ${harness} writes the token only to listed files and .env*`, async () => {
    await withFixtureWorkspace(async (fx) => {
      await withReporter(collectingReporter(), () =>
        // Codex has no built-in model, so its init needs one named.
        initWorkspace({ harness, ...(harness === "codex" && { model: "o-test" }) }, fx.workspace, {
          build: false,
        }),
      );
      const token = fs.readFileSync(workspaceTokenFile(fx.workspace), "utf8").trim();
      const files = holding(fx.workspace, token);
      const unlisted = files.filter(
        (file) =>
          !path.basename(file).startsWith(".env") &&
          !listed.some((l) => file === l || file.endsWith(`/${l}`)),
      );
      assert.deepEqual(unlisted, []);
      // The search sees the token at all, and cursor's copies in the workspace and the code worktree (SW-1537).
      assert.ok(files.includes(WORKSPACE_TOKEN_FILES.workspace), files.join(", "));
      if (harness === "cursor")
        for (const dir of ["", "app"])
          assert.ok(files.includes(path.join(dir, WORKSPACE_TOKEN_FILES.cursor)), files.join(", "));
    });
  });
