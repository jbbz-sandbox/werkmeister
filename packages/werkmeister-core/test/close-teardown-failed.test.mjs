// A close-out whose `docker compose down` failed deleted the folder anyway and reported ok,
// leaving containers (restart: on-failure) that came back with the next Docker start.

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { collectingReporter, withReporter } from "../dist/reporter.js";
import { pinWerkmeisterRoot, withSandboxHome } from "./fixtures.mjs";

pinWerkmeisterRoot();

test("close-out keeps the workspace folder when docker compose down fails", async () => {
  const { removeWorkspace } = await import("../dist/sandbox.js");
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "close-down-fails-")));
  const ws = path.join(tmp, "ws", "stuck");
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(ws, { recursive: true });
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(ws, ".env"), "FEATURE=stuck\n");
  fs.writeFileSync(path.join(ws, "compose.yml"), "services:\n  app:\n    image: fixture\n");
  fs.writeFileSync(
    path.join(bin, "docker"),
    "#!/bin/sh\necho 'fake docker: daemon gone' >&2\nexit 1\n",
    {
      mode: 0o755,
    },
  );
  const prevPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${prevPath}`;
  try {
    await withSandboxHome(
      async () => {
        await assert.rejects(
          withReporter(collectingReporter(), () => removeWorkspace("stuck", { closedOut: true })),
          /NOT deleted: `docker compose down` failed/,
        );
        assert.ok(
          fs.existsSync(path.join(ws, "compose.yml")),
          "the folder keeps compose.yml for a retry",
        );
      },
      {
        config: `paths:\n  workspaces_root: ${path.join(tmp, "ws")}\n  repos_root: ${path.join(tmp, "repos")}\n`,
      },
    );
  } finally {
    process.env.PATH = prevPath;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
