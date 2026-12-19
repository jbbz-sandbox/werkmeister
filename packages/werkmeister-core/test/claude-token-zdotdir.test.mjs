// SW-1494: with-temp-home --claude-token kept the caller's ZDOTDIR, so the Bash tool's login zsh in a probe ran the
// real HOME's .zprofile/.zshrc (and compinit wrote its .zcompdump there).

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { writeTempHomeWrapper } from "../dist/temp_home.js";

process.env.WERKMEISTER_NO_WAIT = "1";

test("--claude-token drops the caller's ZDOTDIR, so a login zsh under it reads the temp HOME's dotfiles", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "claude-token-zdotdir-"));
  try {
    const stub = path.join(root, "stub");
    fs.mkdirSync(stub);
    fs.writeFileSync(
      path.join(stub, "claude"),
      '#!/bin/sh\nprintf "ZDOTDIR=%s\\n" "${ZDOTDIR:-}"\n',
      { mode: 0o755 },
    );
    const r = spawnSync(writeTempHomeWrapper(root), ["--claude-token", "--no-wait", "claude"], {
      encoding: "utf8",
      env: {
        ...process.env,
        HOME: path.join(root, "real-home"),
        PATH: `${stub}:${process.env.PATH}`,
        CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-test-token",
        ZDOTDIR: path.join(root, "real-home", ".config", "zsh"),
      },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^ZDOTDIR=$/m);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
