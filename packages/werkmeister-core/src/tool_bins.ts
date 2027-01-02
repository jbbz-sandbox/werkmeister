/**
 * Child processes under a GUI app's minimal PATH: the augmented env, the
 * `gh`/`docker` overrides, and {@link runCapture}. The `claude` CLI on top of
 * this lives in harness/claude/cli.ts (SW-187).
 */
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { childEnv, dockerBin, gitEnv } from "./child_env.js";
import { envVar, isFixture } from "./config.js";
import { SandboxError, WORKSPACE_ERROR_CODE } from "./errors.js";
import { noteCall } from "./metrics.js";

export { childEnv, dockerBin, gitEnv };

export function stripAnsi(s: string): string {
  return stripVTControlCharacters(s);
}

export async function isExecutable(p: string): Promise<boolean> {
  try {
    await fs.access(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export async function isFile(p: string): Promise<boolean> {
  try {
    return (await fs.stat(p)).isFile();
  } catch {
    return false;
  }
}

/** `gh`, or $WERKMEISTER_GH_BIN (tests point it at a fake); under WERKMEISTER_FIXTURE a stub that fails (SW-177). */
export const ghBin = () => envVar("GH_BIN") || (isFixture() ? fixtureStub("gh") : "gh");

/** `claude`; under WERKMEISTER_FIXTURE $CLAUDE_BIN or a stub that fails, never the caller's (SW-424). */
export const fixtureClaudeBin = () => process.env["CLAUDE_BIN"] || fixtureStub("claude");

/** `codex`, the same way: under WERKMEISTER_FIXTURE $CODEX_BIN or a stub that fails (SW-384). */
export const fixtureCodexBin = () => process.env["CODEX_BIN"] || fixtureStub("codex");

/** `opencode`, the same way: under WERKMEISTER_FIXTURE $OPENCODE_BIN or a stub that fails (SW-911). */
export const fixtureOpencodeBin = () => process.env["OPENCODE_BIN"] || fixtureStub("opencode");

/**
 * *bin*, with `gh` and `docker` resolved through their overrides: childEnv()'s PATH would beat a fake
 * (SW-148, SW-208). Under WERKMEISTER_FIXTURE the agent CLIs and `kubectl` are stubs too (SW-424, SW-911).
 */
export function toolBin(bin: string): string {
  if (bin === "gh") return ghBin();
  if (bin === "docker") return dockerBin();
  if (!isFixture()) return bin;
  if (bin === "claude") return fixtureClaudeBin();
  if (bin === "codex") return fixtureCodexBin();
  if (bin === "opencode") return fixtureOpencodeBin();
  return bin === "kubectl" ? fixtureStub("kubectl") : bin;
}

const stubs = new Map<string, string>();
function fixtureStub(bin: string): string {
  const known = stubs.get(bin);
  if (known) return known;
  const file = path.join(os.tmpdir(), `werkmeister-fixture-${bin}-${process.pid}`);
  writeFileSync(
    file,
    `#!/bin/sh\necho "${bin} called under WERKMEISTER_FIXTURE: $*" >&2\nexit 1\n`,
    {
      mode: 0o755,
    },
  );
  stubs.set(bin, file);
  return file;
}

/**
 * Run a binary, capturing stdout/stderr, with stdin CLOSED so `claude -p`
 * doesn't stall 3s waiting for piped input. Rejects on spawn error or timeout.
 * `"gh"` and `"docker"` resolve through {@link toolBin}. *pin* is record_git.ts's.
 */
export function runCapture(
  bin: string,
  args: string[],
  cwd: string = os.homedir(),
  pin: Record<string, string> = {},
  timeoutMs = 120_000,
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn(toolBin(bin), args, {
      cwd,
      env: { ...childEnv(), ...pin },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(
        new SandboxError(
          `The \`claude\` CLI timed out after ${timeoutMs / 1000}s.`,
          WORKSPACE_ERROR_CODE,
        ),
      );
    }, timeoutMs);
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", (e) => {
      clearTimeout(timer);
      noteCall(bin, args, cwd, null, stderr, start);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      noteCall(bin, args, cwd, code, stderr, start);
      resolve({ stdout, stderr, code });
    });
  });
}

/** Wrap a value in single quotes for a POSIX shell, escaping embedded quotes. */
export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}
