// SW-1218: `test:integration` runs `vscode-test` through this. VS Code 1.93.0 sometimes hangs ~5 min on
// shutdown under xvfb and then SIGSEGVs after every test passed, failing the CI step. The extension host
// runner's own line decides: once it reports exit 0, VS Code gets GRACE_MS to quit, then its process
// group is killed, and a crash or kill after that line passes. No runner line, or a non-zero one, keeps
// vscode-test's exit code.
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

export const RUNNER_OK = "Extension host test runner exit code: 0";
const GRACE_MS = 30_000;

/** Runs *cmd*, echoing its output, and resolves with the exit code the step should have. */
export function runIntegration(cmd, args = [], graceMs = GRACE_MS) {
  return new Promise((resolve) => {
    // Its own process group, so a kill reaches VS Code's helpers too.
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], detached: true });
    let passed = false;
    let timer;
    const watch = (from, to) => {
      let tail = "";
      from.on("data", (d) => {
        to.write(d);
        tail = (tail + d).slice(-4096);
        if (passed || !tail.includes(RUNNER_OK)) return;
        passed = true;
        timer = setTimeout(() => {
          console.error(
            `VS Code still running ${graceMs} ms after the runner exited 0: killing it`,
          );
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {
            /* already gone */
          }
        }, graceMs);
      });
    };
    watch(child.stdout, process.stdout);
    watch(child.stderr, process.stderr);
    child.on("error", (e) => {
      console.error(`${cmd}: ${e.message}`);
      resolve(1);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (passed && code !== 0)
        console.error(
          `VS Code exited ${signal ?? code} after the runner exited 0: passing (SW-1218)`,
        );
      resolve(passed ? 0 : (code ?? 1));
    });
  });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exitCode = await runIntegration("vscode-test");
