/**
 * Regenerates a branch's generated files: runs a service's registry `regenerate:` in a throwaway
 * container, on a copy of the worktree that only lands back when the worktree did not change meanwhile.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import YAML from "yaml";

import { dotDir, sandboxHome } from "./config.js";
import { countFolds, failedRowExcerpt } from "./pr_common.js";
import type { Deps } from "./pr_deps.js";
import { STDIN_GUARD, TEMP_HOME_SCRIPT } from "./temp_home.js";

/** The part of `docker inspect <container>` the regenerate step reads. */
type ContainerInspect = {
  Config?: { Image?: string; WorkingDir?: string; User?: string; Env?: string[] };
  Mounts?: { Type: string; Name?: string; Source: string; Destination: string }[];
};

/** The volumes *ws*'s compose.yml declares and does not mark `external`; empty when it can't be read. */
function ownVolumes(ws: string): Set<string> {
  try {
    const vols = YAML.parse(fs.readFileSync(path.join(ws, "compose.yml"), "utf8"))?.volumes ?? {};
    return new Set(
      Object.entries(vols as Record<string, { name?: string; external?: boolean } | null>)
        .filter(([, v]) => !v?.external)
        .map(([key, v]) => v?.name ?? key),
    );
  } catch {
    return new Set();
  }
}

// In the workspace, not the temp folder: a `pr open` inside a container shares only this path with the host.
const regenerateRoot = (ws: string, dir: string) =>
  path.join(dotDir(ws), ".gate", `regenerate-${path.basename(dir)}`);

/**
 * For `pr rebase`, which runs every commit's build in one git step: a folder no workspace owns (SW-1732).
 * shortcut: a killed run's folder stays until the next `pr rebase` of that worktree; sweep them if they pile up.
 */
export const rebaseRoot = (ws: string, dir: string) =>
  path.join(sandboxHome(), `regenerate-${path.basename(ws)}+${path.basename(dir)}`);

/** The folders of `inWorktreeCopy`'s copy under *root*: the files, and beside them its git folder. */
export const copyFolders = (root: string) => [root, path.join(root, "app"), path.join(root, "git")];

/**
 * The `docker` arguments that run *entry*'s `regenerate:` on `inWorktreeCopy`'s copy, under *root*, of worktree
 * *dir*, or the line that says why it can't.
 */
export async function regenerateArgs(
  ws: string,
  dir: string,
  root: string,
  container: string,
  entry: RegenerateEntry,
  deps: Deps,
): Promise<string[] | string> {
  const inspect = await deps.run("docker", ["inspect", container]);
  let found: ContainerInspect = {};
  try {
    found = JSON.parse(inspect.stdout)[0] ?? {};
  } catch {}
  const mounts = found.Mounts ?? [];
  const source = mounts.find((m) => m.Destination === "/app")?.Source ?? "";
  // `feature` is hand-editable: run only in a container whose /app is this worktree, never another workspace's.
  if (inspect.code || (source !== dir && source !== fs.realpathSync(dir)))
    return `refused: ${container}'s /app is ${source || "not mounted (is it running?)"}, not ${dir}`;
  const { Image, WorkingDir, User } = found.Config ?? {};
  if (!Image) return `failed: cannot read ${container}'s image from docker inspect`;
  // SW-1368: the branch's own build runs in a throwaway container of the service's image with the worktree
  // and the workspace's own volumes (node_modules, the pnpm/corepack tools) only: no Docker socket, no
  // werkmeister home, and none of the machine-wide volumes (pnpm store, turbo cache) every workspace's
  // container shares, which compose.yml declares `external` whatever their name. Of the env, only what finds the tools.
  const own = mounts.filter((m) => m.Type === "volume" && m.Name && ownVolumes(ws).has(m.Name));
  const env = (found.Config?.Env ?? []).filter((e) => /^(PATH|COREPACK_[A-Z_]+)=/.test(e));
  return [
    "run",
    "--rm",
    // With STDIN_GUARD, ends the container when this client is killed (SW-1784).
    "-i",
    "-v",
    `${path.join(root, "app")}:/app`,
    ...own.flatMap((m) => ["-v", `${m.Name}:${m.Destination}`]),
    ...env.flatMap((e) => ["-e", e]),
    ...(WorkingDir ? ["-w", WorkingDir] : []),
    ...(User ? ["-u", User] : []),
    // As `docker exec` did: the image's entrypoint does not run.
    "--entrypoint",
    "sh",
    Image,
    "-c",
    STDIN_GUARD,
    "stdin-guard",
    // `rebase --exec` takes one line: the multi-line wrapper goes base64, eval'd with $0/$@ kept.
    `eval "$(printf %s ${Buffer.from(TEMP_HOME_SCRIPT).toString("base64")} | base64 -d)"`,
    "with-temp-home",
    "--no-wait",
    // SW-1358: the branch's own build runs here, so a run that writes its HOME's .werkmeister fails, as in the gate.
    "--clean-home",
    "sh",
    "-c",
    String(entry[1].regenerate),
  ];
}

/** The regenerate stopped on something a rerun may not meet: a changed worktree, a failed copy, a killed container. */
export class RegenerateDropped extends Error {}

/** The docker arguments that regenerate a copy, and the folder it is made in. */
export interface Regenerate {
  args: string[];
  root: string;
}

/** A copy of a worktree, as `inWorktreeCopy` hands it out. */
interface WorktreeCopy {
  /** Git in the copy, on a detached HEAD at the branch's tip. Throws when it fails. */
  git: (...args: string[]) => Promise<string>;
  /** The same, returning a failure. */
  tryGit: (...args: string[]) => ReturnType<Deps["run"]>;
  gitDir: string;
  /** Throws when a folder on the way to the copy now links elsewhere; `git` and `tryGit` ask it first. */
  stay: () => void;
  /** Move the worktree's branch to the copy's HEAD, or throw when the worktree changed while *what*. */
  land: (what: string) => Promise<void>;
}

/**
 * Run *use* in a copy of worktree *dir*, so an edit made in the worktree meanwhile is neither committed nor lost
 * (SW-1558, SW-1570): only `land` touches the worktree. *regenerate*: what *use* will run on the copy, which then
 * holds the ignored files too; without it the copy is a checkout of HEAD.
 */
export async function inWorktreeCopy<T>(
  ws: string,
  dir: string,
  regenerate: Regenerate | undefined,
  deps: Deps,
  use: (copy: WorktreeCopy) => Promise<T>,
): Promise<T> {
  const tryRun = (...args: string[]) => {
    // SW-1125: no auto gc or maintenance in the shared clone every workspace's worktree uses.
    const quiet = ["core.hooksPath=/dev/null", "maintenance.auto=false", "gc.auto=0"];
    return deps.run("git", [...quiet.flatMap((c) => ["-c", c]), ...args]);
  };
  const run = async (...args: string[]) => {
    const r = await tryRun(...args);
    if (r.code) throw new Error(`git ${args.join(" ")}: ${(r.stderr || r.stdout).trim()}`);
    return r.stdout.trim();
  };
  const here = (...args: string[]) => run("-C", dir, ...args);
  // Out of the workspace, where an agent could make it a link to a folder the steps below then delete and write in
  // (SW-1709). Only `pr open`'s regenerate stays inside: its container can't see any other folder.
  const tmp = regenerate?.root ?? fs.mkdtempSync(path.join(os.tmpdir(), "werkmeister-rebase-"));
  const folders = copyFolders(tmp);
  // The git folder is beside the copy, not in it: the branch's own build must not reach the git config used here.
  const [, copy, gitDir] = folders as [string, string, string];
  const real = fs.realpathSync(ws);
  const inside = tmp.startsWith(dotDir(ws) + path.sep);
  // shortcut: a swap between this check and its step still gets through; run git in a container too if that matters.
  const stay = () => {
    if (!regenerate) return;
    const way = inside ? [dotDir(ws), path.dirname(tmp)] : [];
    const out = [...way, ...folders].find((at) =>
      fs.lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink(),
    );
    if (out && !inside) throw new Error(`${out} is now a link to another folder: remove the link`);
    if (out || fs.realpathSync(ws) !== real)
      throw new Error(`${out ?? ws} links out of the workspace`);
  };
  const inCopy = ["-C", copy, `--git-dir=${gitDir}`, `--work-tree=${copy}`];
  const git = async (...args: string[]) => {
    stay();
    return run(...inCopy, ...args);
  };
  const image = regenerate?.args[regenerate.args.indexOf("--entrypoint") + 2];
  const discard = async () => {
    stay();
    const [uid, gid] = [process.getuid?.() ?? 0, process.getgid?.() ?? 0];
    // On a Linux host what the container wrote is root's.
    if (image && uid && fs.existsSync(tmp))
      await deps.run("docker", [
        ...["run", "--rm", "--network", "none", "--pull", "never", "-u", "0:0"],
        ...["-v", `${tmp}:/copy`, "--entrypoint", "chown", image, "-Rh", `${uid}:${gid}`, "/copy"],
      ]);
    stay();
    fs.rmSync(tmp, { recursive: true, force: true });
  };
  if (regenerate) await discard(); // left by a run that was killed
  try {
    // The start before this can wait for minutes, and copying takes seconds: start from a worktree that is its HEAD.
    const edited = await here("status", "--porcelain");
    if (edited)
      throw new RegenerateDropped(`the worktree changed while the container started:\n${edited}`);
    // The branch's name too: someone may switch to another at the same commit.
    const tip = () => here("rev-parse", "HEAD", "--symbolic-full-name", "HEAD");
    const found = await tip();
    const [head = ""] = found.split("\n");
    const common = await here("rev-parse", "--path-format=absolute", "--git-common-dir");
    stay();
    fs.mkdirSync(path.dirname(tmp), { recursive: true });
    // Not recursive: it fails on a folder or a link someone put there after the discard.
    if (regenerate) fs.mkdirSync(tmp, { mode: 0o700 });
    fs.mkdirSync(copy);
    // From the source repo, not `dir`: clone reads the config of the repo it is given (SW-1679).
    await run("clone", "-q", "--bare", "--shared", common, gitDir);
    // The identity, signing and ignore rules the person set for this repo only.
    await git("config", "include.path", path.join(common, "config"));
    // As the worktree resolves them: a global `includeIf "gitdir:…"` does not match the copy's git folder.
    const who = await deps.run("git", [
      ...["-C", dir, "config", "--null", "--get-regexp", "^(user|author|committer|gpg|commit)\\."],
    ]);
    for (const entry of who.stdout.split("\0").filter(Boolean)) {
      const [key = "", ...value] = entry.split("\n");
      await git("config", "--add", key, value.join("\n"));
    }
    stay();
    if (fs.existsSync(path.join(common, "info")))
      fs.cpSync(path.join(common, "info"), path.join(gitDir, "info"), { recursive: true });
    await git("update-ref", "--no-deref", "HEAD", head);
    // The ignored files too: the build needs each package's node_modules, which only the root one is a volume for.
    const copyWorktree = async () => {
      stay();
      fs.rmSync(copy, { recursive: true, force: true });
      await fs.promises.cp(dir, copy, {
        recursive: true,
        verbatimSymlinks: true,
        preserveTimestamps: true,
        mode: fs.constants.COPYFILE_FICLONE,
        // cp throws on a socket or a pipe, which a dev server may keep here.
        filter: (src) => {
          const s = fs.lstatSync(src, { throwIfNoEntry: false });
          const copied = s?.isFile() || s?.isDirectory() || s?.isSymbolicLink();
          // Nor a folder's own `.git`: committed as a submodule, its config would run commands in git here (SW-1679).
          // In any case: macOS finds `.GIT` as `.git`.
          return Boolean(copied) && path.basename(src).toLowerCase() !== ".git";
        },
      });
    };
    if (regenerate) {
      // A watcher can delete a file mid-copy: once more, then stop.
      await copyWorktree()
        .catch(copyWorktree)
        .catch((e: Error) => {
          throw new RegenerateDropped(`cannot copy the worktree: ${e.message}`);
        });
      await git("reset", "-q");
      const late = await git("status", "--porcelain");
      if (late) throw new RegenerateDropped(`the worktree changed while it was copied:\n${late}`);
    } else await git("reset", "-q", "--hard");
    const land = async (what: string) => {
      const to = await git("rev-parse", "HEAD");
      // Before the check: --keep below saves an edit made after it, not a commit.
      if (to !== head)
        await here("fetch", "-q", "--no-tags", "--no-recurse-submodules", gitDir, "HEAD");
      const now = await here("status", "--porcelain");
      if (now || (await tip()) !== found)
        throw new RegenerateDropped(
          `the worktree changed while ${what}, so its result was dropped${now && `:\n${now}`}`,
        );
      if (to !== head) await here("reset", "-q", "--keep", to);
    };
    const tryGit = async (...args: string[]) => {
      stay();
      return tryRun(...inCopy, ...args);
    };
    return await use({ git, tryGit, gitDir, stay, land });
  } finally {
    // A copy that can't go is not the caller's failure: the next regenerate, close-out or the temp folder's own
    // clean-up removes it.
    await discard().catch(() => {});
  }
}

/**
 * SW-1679: run in the copy after each regenerate, before any git there. The branch's build can write a `.git` into a
 * folder committed as a submodule, and git here would run the commands its config names. The copy's own is beside it.
 */
export const DROP_GIT_DIRS = [
  "find",
  ".",
  "-iname",
  ".git",
  "-prune",
  "-exec",
  "rm",
  "-rf",
  "{}",
  "+",
];

/**
 * SW-1279: after `pr open`'s own rebase, run *entry*'s `regenerate:` on the rebased HEAD and fold each file it
 * changes into the branch commit that last touched it. Returns those files, none when all were current. On a
 * throw the worktree and HEAD are as they were found.
 */
export async function regenerateRebased(
  ws: string,
  dir: string,
  onto: string,
  container: string,
  entry: RegenerateEntry,
  deps: Deps,
): Promise<string[]> {
  const root = regenerateRoot(ws, dir);
  const args = await regenerateArgs(ws, dir, root, container, entry, deps);
  if (typeof args === "string") throw new Error(args);
  const refs = await deps.run("git", ["-C", dir, "rev-parse", onto, "ORIG_HEAD"]);
  if (refs.code) throw new Error(`git rev-parse ${onto} ORIG_HEAD: ${refs.stderr.trim()}`);
  const [base, before] = refs.stdout.trim().split("\n") as [string, string];
  return inWorktreeCopy(ws, dir, { args, root }, deps, async ({ git, gitDir, stay, land }) => {
    const ran = await deps.run("docker", args);
    // docker's own failure, and a kill for lack of memory, may pass on a rerun.
    if (ran.code)
      throw new ([125, 137].includes(ran.code) ? RegenerateDropped : Error)(
        `${entry[0]}'s regenerate: exited ${ran.code}\n${failedRowExcerpt(ran.stdout + ran.stderr, 15)}`,
      );
    const [find = "", ...rest] = DROP_GIT_DIRS;
    stay();
    const dropped = await deps.run(find, rest, path.join(path.dirname(gitDir), "app"));
    if (dropped.code)
      throw new Error(`cannot remove a .git folder regenerate: wrote: ${dropped.stderr.trim()}`);
    const changed = await git("diff", "--name-only");
    const added = await git("ls-files", "--others", "--exclude-standard");
    const files = `${changed}\n${added}`.split("\n").filter(Boolean);
    // From before the rebase (ORIG_HEAD), by subject: a change both sides made alike is gone from the rebased commit.
    const bySubject = new Map<string, string[]>();
    for (const f of files) {
      const subject = await git("log", "-1", "--format=%s", `${base}..${before}`, "--", f);
      if (!subject)
        throw new Error(
          `${entry[0]}'s regenerate: also changed ${f}, which no commit of this branch touches`,
        );
      bySubject.set(subject, [...(bySubject.get(subject) ?? []), f]);
    }
    for (const [subject, own] of bySubject)
      await git("commit", "-q", "-m", `fixup! ${subject}`, "--", ...own);
    if (files.length) {
      const tree = await git("rev-parse", "HEAD^{tree}");
      await git(
        "-c",
        "sequence.editor=true",
        "-c",
        "core.editor=true",
        "rebase",
        "-q",
        // Before git 2.44 `--autosquash` needs `-i`; the no-op sequence editor keeps it non-interactive.
        "-i",
        "--autosquash",
        "--no-update-refs",
        base,
      );
      // The rebase dropped that commit as empty, so nothing took the fixup.
      if (await countFolds(gitDir, base, deps))
        throw new Error(`no commit left to amend ${files.join(", ")} into`);
      // Two commits with one subject: git amends the older, and a union merge then mangles the file without a stop.
      if ((await git("rev-parse", "HEAD^{tree}")) !== tree)
        throw new Error(`amending ${files.join(", ")} changed the result`);
    }
    // An edit or a commit made meanwhile stops here, also with no diff: the tests after this read the worktree.
    await land(`${entry[0]}'s regenerate: ran`);
    return files;
  });
}

/**
 * The files `.gitattributes` marks `linguist-generated` that `<onto>..HEAD` changes (with *foldsOnly*, that its
 * `fixup!`, `squash!` and `amend!` commits change), which need a regenerate at each commit, and the service of
 * repo *name* with a registry `regenerate:`, if one has it (SW-1292, SW-1346).
 */
export async function regenerateNeed(
  dir: string,
  name: string,
  onto: string,
  deps: Deps,
  foldsOnly = false,
): Promise<{ generated: string[]; entry?: RegenerateEntry }> {
  const git = (...args: string[]) => deps.run("git", ["-C", dir, ...args]);
  const listed = foldsOnly
    ? await git(
        "log",
        "--format=",
        "--name-only",
        "-E",
        "--grep=^(fixup|squash|amend)! ",
        `${onto}..HEAD`,
      )
    : await git("diff", "--name-only", `${onto}...HEAD`);
  const touched = [...new Set(listed.stdout.split("\n").filter(Boolean))];
  const attrs = touched.length
    ? (await git("check-attr", "linguist-generated", "--", ...touched)).stdout
    : "";
  const generated = [...attrs.matchAll(/^(.+): linguist-generated: (?:set|true)$/gm)].map(
    (m) => m[1],
  );
  return { generated, entry: regenerateEntry(name, deps) };
}

type RegenerateEntry = [string, Deps["services"][string]];

/** The service of repo *name* with a `regenerate:` in the machine registry, if one has it. */
export const regenerateEntry = (name: string, deps: Deps): RegenerateEntry | undefined =>
  Object.entries(deps.services).find(
    ([, s]) => s.repo === name && typeof s.regenerate === "string" && s.regenerate.trim(),
  );
