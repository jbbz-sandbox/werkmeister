/**
 * The shell-edit half of `werkmeister internal pr-guard` (SW-1357): refuses `sed -i`, `perl -pi` and
 * redirects into a code worktree, and `git checkout -- <path>` / `git restore <path>` over unstaged edits.
 * The contracts said so in words, and agents did it anyway: one lost an uncommitted fix (sw-1272).
 *
 * A steer, not a boundary: `tee`, `cp` or a script still write. A form it can't read passes.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { findRecordRoot } from "./dot_dir.js";
import { EXEC_OPTIONS, programAt, type Scope, shellScript, simpleCommands } from "./shell_scan.js";

const SED_IN_PLACE = /^(-[nErsualz]*[iI]|--in-place)/;
// Only switches that take no value may come before the `i`, so `-Mstrict` and `-e` scripts don't match.
const PERL_IN_PLACE = /^-[\dacnplsStTuUwW]*i/;

/** Stands for the files xargs adds to its command. */
const XARGS_FILES = "$@";

/** *word* as an absolute path, or null when it hangs on a variable or an unknown cwd. */
export function resolveWord(word: string, cwd: string | null): string | null {
  const w = word.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, () => os.homedir());
  if (w.startsWith("$")) return null;
  if (path.isAbsolute(w)) return path.normalize(w);
  return cwd && path.join(cwd, w);
}

/** Whether *file*'s nearest git checkout is a code worktree: one under a workspace, not the workspace's own. */
function inCodeWorktree(file: string | null): boolean {
  if (!file) return false;
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, ".git"))) {
      const root = findRecordRoot(dir);
      return root !== null && root !== dir;
    }
    if (dir === path.dirname(dir)) return false;
  }
}

const editReason = (what: string, file: string) =>
  `${what} \`${file}\` is refused: it edits a file in a code worktree through the shell. ` +
  "Use the Edit or Write tool. Send command output to the scratchpad or to the workspace folder " +
  "outside the code worktrees.";

/**
 * The files under *paths* whose unstaged edits a restore would overwrite. Not staged content, which the contracts'
 * recipes restore over on purpose; not deleted files; not conflicted ones, where a WIP commit would keep the markers.
 */
function unstagedEdits(dir: string, paths: string[]): string[] {
  const diff = spawnSync(
    "git",
    ["-C", dir, "diff", "--name-status", "--no-renames", "-z", "--", ...paths],
    { encoding: "utf8", timeout: 3_000, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } },
  );
  if (diff.status !== 0) return [];
  const edited = new Set<string>();
  const conflicted = new Set<string>();
  const fields = diff.stdout.split("\0");
  for (let i = 0; i + 1 < fields.length; i += 2) {
    if (fields[i] === "U") conflicted.add(fields[i + 1]);
    else if (fields[i] !== "D") edited.add(fields[i + 1]);
  }
  return [...edited].filter((f) => !conflicted.has(f));
}

function gitDeny(args: string[], cwd: string | null): string | null {
  let dir = cwd;
  let i = 0;
  for (; args[i]?.startsWith("-"); i++) {
    if (args[i] === "-C") dir = resolveWord(args[++i] ?? "", dir);
    else if (args[i] === "-c") i++;
  }
  const sub = args[i];
  if ((sub !== "checkout" && sub !== "restore") || !dir || !findRecordRoot(dir)) return null;
  const rest = args.slice(i + 1);
  const dashes = rest.indexOf("--");
  const opts = dashes < 0 ? rest : rest.slice(0, dashes);
  const has = (re: RegExp) => opts.some((a) => re.test(a));
  if (sub === "restore" && has(/^(--staged|-W?S)$/) && !has(/^(--worktree|-S?W|-WS)$/)) return null;
  if (sub === "checkout" && has(/^(-[bB]|--orphan|--detach)$/)) return null;
  const at = dir;
  const paths =
    dashes >= 0
      ? rest.slice(dashes + 1)
      : opts.filter(
          (a, k) =>
            !a.startsWith("-") &&
            !/^(-s|--source)$/.test(opts[k - 1] ?? "") &&
            // Without `--`, git reads a checkout argument as a branch first.
            (sub === "restore" || a === XARGS_FILES || fs.existsSync(path.resolve(at, a))),
        );
  if (!paths.length) return null;
  // A path the shell fills in (`"$f"`, `$(git diff --name-only)`) may be any file here.
  const lost = unstagedEdits(
    dir,
    paths.map((p) => (p.includes("$") ? "." : p)),
  );
  if (!lost.length) return null;
  const named = lost.slice(0, 3).join("`, `") + (lost.length > 3 ? "`, `…" : "");
  return (
    `\`git ${sub}\` is refused: it would overwrite uncommitted changes in \`${named}\`. ` +
    'Make a WIP commit first, in its own Bash call (`git add <path>`, then `git commit -m "wip"`), ' +
    "or undo the edit with the Edit tool."
  );
}

function commandDeny(words: string[], cwd: string | null, depth: number): string | null {
  const k = programAt(words);
  if (k < 0 || depth > 4) return null;
  const name = path.posix.basename(words[k]);
  const args = words.slice(k + 1);
  if (words.slice(0, k).includes("xargs")) args.push(XARGS_FILES);
  if (name === "git") return gitDeny(args, cwd);
  if (name === "eval") return editDeny(args.join(" "), cwd, depth + 1);
  const script = shellScript(name, args);
  if (script !== null) return editDeny(script, cwd, depth + 1);
  if (name === "find") {
    const x = args.findIndex((a) => EXEC_OPTIONS.get("find")?.test(a));
    const end = args.findIndex((a, n) => n > x && /^[;+]$/.test(a));
    const found = args.slice(x + 1, end < 0 ? undefined : end);
    return x < 0
      ? null
      : commandDeny(
          found.map((a) => (a === "{}" ? path.join(args[0], "{}") : a)),
          cwd,
          depth + 1,
        );
  }
  const inPlace =
    ((name === "sed" || name === "gsed") && args.some((a) => SED_IN_PLACE.test(a))) ||
    (name === "perl" && args.some((a) => PERL_IN_PLACE.test(a)));
  if (!inPlace) return null;
  // The script argument looks like a relative path too, so an argument counts as a file when it exists or comes last.
  const file = args.find((a, n) => {
    if (!a) return false; // BSD sed's `-i ''`
    // `for f in …; do sed -i … "$f"`: an unknown file counts as one in the cwd.
    const p = resolveWord(a, cwd) ?? (cwd && path.join(cwd, a));
    return (n === args.length - 1 || (p && fs.existsSync(p))) && inCodeWorktree(p);
  });
  return file === undefined
    ? null
    : editReason(name === "perl" ? "`perl -i` on" : "`sed -i` on", file);
}

/** Why the shell line *command*, run in *start*, is refused, or null to allow it. */
export function editDeny(command: string, start: string | null, depth = 0): string | null {
  const cwds = new Map<Scope, string | null>();
  const cwdOf = (s: Scope): string | null =>
    cwds.has(s) ? (cwds.get(s) ?? null) : s.parent ? cwdOf(s.parent) : start;
  for (const { words, writes, scope } of simpleCommands(command)) {
    const cwd = cwdOf(scope);
    const target = writes.find((w) => inCodeWorktree(resolveWord(w, cwd)));
    if (target !== undefined) return editReason("A shell redirect into", target);
    const k = programAt(words);
    if (words[k] === "cd") {
      const to = words.slice(k + 1).find((a) => !/^-./.test(a)) ?? "~";
      cwds.set(scope, to === "-" ? null : resolveWord(to, cwd));
      continue;
    }
    const reason = commandDeny(words, cwd, depth);
    if (reason) return reason;
  }
  return null;
}
