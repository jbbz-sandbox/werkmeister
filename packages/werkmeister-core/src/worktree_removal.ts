/** Removing a worktree whose files a container may own (SW-1559, SW-1571). */

import * as fs from "node:fs";
import * as path from "node:path";
import { parse as parseYaml } from "yaml";
import { writeLastStop } from "./agent_state.js";
import { ProcError, run } from "./proc.js";
import { info, warn } from "./reporter.js";
import { runCapture, stripAnsi } from "./tool_bins.js";

/**
 * SW-1559: a service container runs as root, so on a Linux host what it wrote in the mounted worktrees is root's
 * and a delete stops there, partway. Give *target*, *workspace* or a folder in it, back to this user from a
 * container, in an image the workspace already has. Returns why some file is still another user's, or null.
 */
export async function reclaimFiles(workspace: string, target: string): Promise<string | null> {
  const uid = process.getuid?.() ?? 0;
  if (!uid) return null;
  const foreign = async () =>
    (await runCapture("find", [target, "!", "-uid", String(uid), "-print", "-quit"])).stdout.trim();
  if (!(await foreign())) return null;
  const owner = `${uid}:${process.getgid?.() ?? uid}`;
  let why = "compose.yml names no image";
  const compose = await fs.promises
    .readFile(path.join(workspace, "compose.yml"), "utf8")
    .catch(() => "");
  const services = Object.values(
    (parseYaml(compose)?.services ?? {}) as Record<string, { image?: string }>,
  );
  for (const image of new Set(services.map((s) => s.image))) {
    if (!image) continue;
    const r = await runCapture("docker", [
      ...["run", "--rm", "--network", "none", "--pull", "never", "-u", "0:0"],
      // -h: change a symlink itself, never the file it points at.
      ...["-v", `${target}:${target}`, "--entrypoint", "chown", image, "-Rh", owner, target],
    ]).catch((e: Error) => ({ code: null, stderr: e.message }));
    why = `${image}: ${stripAnsi(r.stderr).trim() || `chown exited ${r.code}`}`;
    if (r.code === 0) break;
  }
  const left = await foreign();
  return left
    ? `its containers left files another user owns (${left}), and a container could not chown them (${why}). ` +
        `Run \`sudo chown -Rh ${owner} ${target}\``
    : null;
}

/**
 * Stop *workspace*'s running containers that mount *dest* or a folder in it: `workspace init` leaves a dropped
 * repo's containers up, and one could write root's files there again after the chown. Returns why it couldn't.
 */
function stopContainersOn(workspace: string, dest: string): string | null {
  const unknown = (why: string) => `could not ask Docker what mounts it: ${why.trim()}`;
  let found: string;
  try {
    const label = `label=com.docker.compose.project.working_dir=${workspace}`;
    const opts = { capture: true, timeout: 20 };
    const ps = run(["docker", "ps", "-q", "--filter", label], opts);
    if (ps.status !== 0) {
      // Docker is down: nothing runs. A user who may not use its socket gets "permission denied … connect".
      if (/connect/i.test(ps.stderr) && !/permission denied/i.test(ps.stderr)) return null;
      return unknown(ps.stderr);
    }
    const ids = ps.stdout.split("\n").filter(Boolean);
    if (!ids.length) return null;
    const format = '{{.Name}}{{range .Mounts}}{{"\\t"}}{{.Source}}{{end}}';
    const inspect = run(["docker", "inspect", "--format", format, ...ids], opts);
    // It also exits 1 when one of them has just gone; the rest are still printed.
    const failed = inspect.stderr.split("\n").filter((l) => l && !/no such/i.test(l));
    if (inspect.status !== 0 && failed.length) return unknown(failed.join("\n"));
    found = inspect.stdout;
  } catch (e) {
    if (e instanceof ProcError && e.code === "ENOENT") return null; // No Docker here.
    // A timeout on a loaded host must not read as "nothing runs".
    return unknown((e as Error).message);
  }
  const names = found
    .split("\n")
    .map((l) => l.split("\t"))
    .filter(([, ...mounts]) => mounts.some((m) => m === dest || m.startsWith(`${dest}${path.sep}`)))
    .map(([name = ""]) => name.replace(/^\//, ""));
  if (!names.length) return null;
  info(`Stopping ${names.join(", ")}, which mounts ${dest}: that worktree is being removed`);
  try {
    // SW-1603: a gate row running in one of them names this stop.
    writeLastStop(workspace, {
      at: new Date().toISOString(),
      why: `removing the worktree ${path.basename(dest)}`,
      killed: [],
      asked: true,
      containers: names,
    });
  } catch (e) {
    warn(`Could not record why ${names.join(", ")} stopped: ${(e as Error).message}`);
  }
  try {
    run(["docker", "stop", ...names], { capture: true, check: true, timeout: 60 });
    return null;
  } catch (e) {
    return `could not stop ${names.join(", ")}, which mounts it: ${(e as Error).message}`;
  }
}

/**
 * Force-remove *workspace*'s worktree at *dest* and delete its *branch* in *src*.
 *
 * Returns `[ok, message]`. `git worktree remove` never deletes the branch
 * the worktree add created, so we delete it too — otherwise re-adding the same
 * repo later fails with "branch already exists". Branch deletion failure is
 * non-fatal (reported in the message) since the worktree itself is gone.
 */
export async function removeWorktree(
  workspace: string,
  src: string,
  dest: string,
  branch: string,
): Promise<[boolean, string]> {
  // SW-1571: before git starts. It unregisters the worktree even when it can't delete a file, so no rerun finishes.
  const stuck = stopContainersOn(workspace, dest) ?? (await reclaimFiles(workspace, dest));
  if (stuck) return [false, `nothing was deleted, so rerun once this is fixed: ${stuck}`];
  const result = run(["git", "-C", src, "worktree", "remove", "--force", dest], {
    capture: true,
  });
  if (result.status !== 0) {
    return [false, result.stderr.trim() || `could not remove worktree ${dest}`];
  }
  const branchResult = run(["git", "-C", src, "branch", "-D", branch], { capture: true });
  if (branchResult.status !== 0) {
    return [true, `worktree removed but branch ${branch} lingered: ${branchResult.stderr.trim()}`];
  }
  return [true, ""];
}
