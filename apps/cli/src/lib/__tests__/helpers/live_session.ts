import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

/** A running process named claude, which is how a live session is told from a reused pid. Kill it when done. */
export async function fakeClaude(): Promise<ChildProcess> {
  const child = spawn(
    process.execPath,
    ["-e", 'process.title = "claude"; console.log("named"); setTimeout(() => {}, 300_000)'],
    { argv0: "claude", cwd: "/", stdio: ["ignore", "pipe", "inherit"] },
  );
  await new Promise<void>((resolve, reject) => {
    child.stdout?.once("data", () => resolve());
    child.once("exit", (code) => reject(new Error(`the stand-in claude exited (${code})`)));
  });
  return child;
}

/** A `focus` workspace under *root*, its session held by *pid* when given. */
export function focusWorkspace(root: string, name: string, pid?: number): string {
  const dir = path.join(root, name);
  fs.mkdirSync(path.join(dir, ".werkmeister", "sessions"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".werkmeister", "workspace.yml"), "labels: [focus]\n");
  const at = new Date().toISOString();
  if (pid)
    fs.writeFileSync(
      path.join(dir, ".werkmeister", "sessions", "s1.json"),
      JSON.stringify({ status: "idle", at, last: at, pid }),
    );
  return dir;
}

/** node's folder and *dir* with only `ps` in it: enough to see a live session, and no other tool of the host's. */
export function pathWithPs(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const ps = execFileSync("sh", ["-c", "command -v ps"], { encoding: "utf8" }).trim();
  fs.symlinkSync(ps, path.join(dir, "ps"));
  return `${path.dirname(process.execPath)}:${dir}`;
}
