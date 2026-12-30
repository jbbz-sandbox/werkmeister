/**
 * werkmeister internal branch-cli <werkmeister args>
 *
 * SW-555: runs this workspace's werkmeister worktree build (`apps/cli/dist/main.js`) from the host,
 * against the workspace's real containers. main.ts hands it raw argv, so the args never meet commander.
 */

import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { parseArgs } from "node:util";
import { containerOf, sandboxRoot } from "werkmeister-core/config";
import { readEnvFile } from "werkmeister-core/env_file";
import { gitEnv } from "werkmeister-core/proc";
import { repoDirs } from "werkmeister-core/standards";

// Branch code runs with the real ~/.werkmeister, so only verbs scoped to this workspace: no daemon, machine or infra.
const ALLOWED = ["pr gate", "feature up", "feature stop", "feature status"];
/** SW-1314: the whole argv, since without the flag it recreates the containers every workspace shares. */
const DRY_RUN = "infra connect --dry-run";

/** SW-975: the nearest folder above the cwd with a .werkmeister/workspace.yml; no `.git` fallback. */
function workspaceAbove(dir: string): string | null {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, ".werkmeister", "workspace.yml"))) return d;
    if (path.dirname(d) === d) return null;
  }
}

function refuse(message: string): void {
  console.error(`branch-cli: ${message}`);
  process.exitCode = 2;
}

export async function run(argv: string[]): Promise<void> {
  const dryRun = argv.join(" ") === DRY_RUN;
  if (!dryRun && !ALLOWED.includes(argv.slice(0, 2).join(" ")))
    return refuse(
      `runs only ${[...ALLOWED, DRY_RUN].map((v) => `\`${v}\``).join(", ")}; got \`${argv.join(" ")}\``,
    );
  // `feature up infra` and `feature stop infra` act on the shared containers, not a workspace (SW-1654).
  if (argv.slice(2).includes("infra"))
    return refuse("not for `infra`, which every workspace shares: use the installed CLI");
  const ws = workspaceAbove(process.cwd());
  if (!ws) return refuse("not inside a workspace: no .werkmeister/workspace.yml above the cwd");
  let feature = "";
  try {
    feature = readEnvFile(path.join(ws, ".env"))["FEATURE"] ?? "";
  } catch {}
  feature ||= "<feature>";
  // Another feature is another workspace's containers (SW-1654). Only these options: one that
  // commander knows and this parse doesn't, as `-w` or `--log-level`, can hide another feature's name.
  const { positionals } = parseArgs({
    args: argv,
    strict: false,
    options: { service: { type: "string" } },
  });
  if (
    ["up", "stop"].includes(argv[1]) &&
    argv[0] === "feature" &&
    (argv.some((a) => a.startsWith("-") && !/^--(dev$|service(=|$))/.test(a)) ||
      positionals.slice(2).some((name) => name !== feature))
  )
    return refuse(
      `only for this workspace's feature, \`${feature}\`, with --dev or --service; got \`${argv.join(" ")}\``,
    );
  const wt = repoDirs(ws).find((d) => fs.existsSync(path.join(d, "apps", "cli", "werkmeister")));
  if (!wt) return refuse(`no werkmeister worktree in ${ws}`);
  const main = path.join(wt, "apps", "cli", "dist", "main.js");
  if (!fs.existsSync(main)) {
    return refuse(
      `${main} is not built. Build it in the container: ` +
        `docker exec -w /app ${containerOf(feature, "werkmeister-core")} pnpm turbo run build --filter=werkmeister`,
    );
  }
  let head = "?";
  try {
    head = execFileSync("git", ["-C", wt, "rev-parse", "--short", "HEAD"], {
      encoding: "utf8",
      env: gitEnv(),
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {}
  // SW-975: the child checks its build stamp first and may refuse (exit 2), so this is not yet a run.
  console.error(`branch-cli: checking and running ${main} (worktree at ${head})`);

  const root = sandboxRoot();
  const nodePath = [path.join(root, "node_modules"), process.env.NODE_PATH].filter(Boolean);
  const env = {
    ...process.env,
    // The installed root, not the worktree: sandboxRoot() also places the shared Caddy and k8s-forwards.
    // The dry run places nothing, and is there to show the worktree's own compose file.
    WERKMEISTER_ROOT: dryRun ? path.join(wt, "apps", "cli") : root,
    // shortcut: dockerode resolves from the installed CLI, so a branch that bumps dockerode runs main's copy; upgrade if a branch needs its own.
    NODE_PATH: nodePath.join(path.delimiter),
    WERKMEISTER_BRANCH_CLI: "1",
  };
  process.exitCode = await new Promise<number>((resolve) => {
    const child = spawn(process.execPath, [main, ...argv], { stdio: "inherit", env });
    child.on("error", () => resolve(1));
    child.on("exit", (code) => resolve(code ?? 1));
  });
}
