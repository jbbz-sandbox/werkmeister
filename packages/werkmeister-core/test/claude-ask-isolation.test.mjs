// SW-1768: refine and the issue forms send text other people can write, so a question asked without
// tools must not load the person's settings, plugins or MCP servers: an MCP tool their settings allow
// would run. A fake `claude` records the flags the SDK starts it with.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { askClaude } from "../dist/harness/claude/cli.js";
import { withSandboxHome } from "./fixtures.mjs";

// Fixture mode takes CLAUDE_BIN as given, so a missing fake never falls back to a real CLI.
process.env.WERKMEISTER_FIXTURE = "1";

const flags = (opts) =>
  withSandboxHome(async (home) => {
    const log = path.join(home, "args.txt");
    const bin = path.join(home, "claude");
    fs.writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$@" > '${log}'\n`, { mode: 0o755 });
    process.env.CLAUDE_BIN = bin;
    try {
      // The fake answers nothing, so there is no answer: only its flags matter here.
      assert.equal(await askClaude("q", opts), null);
    } finally {
      delete process.env.CLAUDE_BIN;
    }
    return fs.readFileSync(log, "utf8").split("\n");
  });

test("a question without tools loads no settings and no MCP servers", async () => {
  const args = await flags();
  assert.equal(args[args.indexOf("--tools") + 1], "");
  assert.ok(args.includes("--setting-sources="), args.join(" "));
  assert.ok(args.includes("--strict-mcp-config"), args.join(" "));
});

test("one asked with tools keeps the person's own", async () => {
  const args = await flags({ tools: true });
  assert.ok(args.includes("bypassPermissions"), args.join(" "));
  assert.ok(!args.some((a) => a.startsWith("--setting-sources")), args.join(" "));
  assert.ok(!args.includes("--strict-mcp-config"), args.join(" "));
});
