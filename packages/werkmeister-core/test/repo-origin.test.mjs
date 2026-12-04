// Registry repos live under whichever owners they belong to: each clone's origin says which,
// with no machine-wide org (it replaced overrides.github_org).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { cloneOrigins, withSandboxHome } from "./fixtures.mjs";

test("each registry repo's slug and owner come from its own clone's origin", async () => {
  const { registryOwners, registryRepoSlugs, repoSlug } = await import("../dist/repo_origin.js");
  const root = cloneOrigins(fs.mkdtempSync(path.join(os.tmpdir(), "repo-origin-")), {
    web: "acme/web",
    api: "other-co/api-server",
    tools: "acme/tools",
  });
  // Not on GitHub: no slug, so nothing links to a guessed URL.
  fs.mkdirSync(path.join(root, "gitlab"));
  execFileSync("git", ["init", "-q", path.join(root, "gitlab")]);
  execFileSync("git", [
    "-C",
    path.join(root, "gitlab"),
    "remote",
    "add",
    "origin",
    "git@gitlab.com:x/y.git",
  ]);
  try {
    await withSandboxHome(
      async () => {
        assert.equal(repoSlug("api"), "other-co/api-server");
        assert.equal(repoSlug("gitlab"), null);
        assert.equal(repoSlug("not-cloned"), null);
        assert.deepEqual(registryRepoSlugs(), ["acme/tools", "acme/web", "other-co/api-server"]);
        assert.deepEqual(registryOwners(), ["acme", "other-co"]);
      },
      {
        config: `paths:\n  repos_root: ${root}\n`,
        services:
          "services: {}\nrepos:\n  web: {}\n  api: {}\n  tools: {}\n  gitlab: {}\n  not-cloned: {}\n",
      },
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
