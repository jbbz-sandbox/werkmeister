/**
 * The shell-edit half of `werkmeister internal pr-guard` (SW-1357): refuses `sed -i`, `perl -pi`, `cp`, `mv` and
 * redirects into a code worktree, and `git checkout -- <path>` / `git restore <path>` over unstaged edits.
 * The contracts said so in words, and agents did it anyway: one lost an uncommitted fix (sw-1272).
 *
 * A steer, not a boundary: `tee` or a script still write. A form it can't read passes.
 * Left open on purpose (SW-1655): a `node` heredoc and `node -e`. The path is built inside JavaScript, so a check
 * would guess from text such as `writeFileSync`, miss computed paths and refuse scripts that write elsewhere.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { dockerDeny } from "./docker_guard.js";
import { findRecordRoot } from "./dot_dir.js";
import {
  EXEC_OPTIONS,
  programAt,
  type Scope,
  SHELL_KEYWORDS,
  type SimpleCommand,
  shellScript,
  simpleCommands,
} from "./shell_scan.js";

export const SED_IN_PLACE = /^(-[nErsualz]*[iI]|--in-place)/;
// Only switches that take no value may come before the `i`, so `-Mstrict` and `-e` scripts don't match.
export const PERL_IN_PLACE = /^-[\dacnplsStTuUwW]*i/;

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

const unresolvedReason = (what: string, file: string) =>
  `${what} \`${file}\` is refused: its path can't be resolved from the command, so it may be a file in this code ` +
  "worktree. Use the Edit or Write tool, or write the path out in full.";

/** The variables that a command's assignments set, kept per scope: a subshell's end with it. */
class Vars {
  private readonly scopes = new Map<Scope, Map<string, string>>();

  /** *outer* looks a variable up in the command that runs this one through `bash -c` or `eval`. */
  constructor(private readonly outer: (word: string) => string) {}

  /** *word* with the variable it starts with filled in, when the command set it. */
  expand(word: string, scope: Scope): string {
    return word.replace(
      /^\$(?:(\w+)|\{(\w+)\})/,
      (ref, bare, braced) => this.lookup(bare ?? braced, scope) ?? this.outer(ref),
    );
  }

  private lookup(name: string, scope: Scope): string | undefined {
    for (let s: Scope | undefined = scope; s; s = s.parent) {
      const value = this.scopes.get(s)?.get(name);
      if (value !== undefined) return value;
    }
    return undefined;
  }

  /** Records what *words* assign, when the command is only that: `C=x cmd` sets it for `cmd` alone. */
  assign(words: string[], scope: Scope): void {
    const k = programAt(words);
    const program = words[k] ?? "";
    const args = words.slice(k + 1);
    if (/^(for|select)$/.test(program)) this.set(args[0] ?? "", null, scope);
    else if (/^(read|mapfile|readarray|printf)$/.test(program))
      for (const name of args) this.set(name, null, scope);
    else if (k < 0 || /^((export|declare|local|readonly|typeset)$|\w+\+=)/.test(program))
      for (const word of words) {
        const [, name, append, value] = /^(\w+)(\+?)=([\s\S]*)$/.exec(word) ?? [];
        if (name !== undefined) this.set(name, append ? null : value, scope);
      }
  }

  /**
   * Keeps *value* only when it is certain: one plain path, for a name not set before. Any other name stays `$name`,
   * unknown: a loop, a branch or a list of files would make the filled-in path wrong and hide a worktree edit.
   */
  private set(name: string, value: string | null, scope: Scope): void {
    if (!/^[A-Za-z_]\w*$/.test(name)) return;
    const file = value && this.expand(value, scope).replace(/^~(?=\/|$)/, () => os.homedir());
    const certain =
      file && this.lookup(name, scope) === undefined && /^\$?[^\s{}*?[\\$`]+$/.test(file);
    const own = this.scopes.get(scope) ?? new Map<string, string>();
    this.scopes.set(scope, own.set(name, certain ? file : `$${name}`));
  }
}

/** *words* with the wrapper forms `programAt` misses spelled as it knows them: `/usr/bin/env`, xargs's `-0I {}`. */
export function plainWrappers(words: string[]): string[] {
  const x = words.findIndex((w) => path.posix.basename(w) === "xargs");
  const plain = words.flatMap((w, n) =>
    x >= 0 && n > x && /^-[0prtx]+[IdLnPs]$/.test(w) ? [w.slice(0, -1), `-${w.slice(-1)}`] : [w],
  );
  for (let k = programAt(plain); k >= 0; k = programAt(plain)) {
    const base = path.posix.basename(plain[k]);
    const isWrapper = programAt([base, "x"]) === 1;
    if (base === plain[k] || !isWrapper) break;
    plain[k] = base;
  }
  return plain;
}

/**
 * *command* with a folder fresh from `mktemp -d` written out: the scanner keeps no substitution's or pipe's output, so
 * it would count as any unknown path. Only with one `cp` of plain paths, and for `pushd` only when that is the whole
 * command: the shell has too many ways back (`pushd +1`, `~-`, `… & cp`) to list the ones to refuse.
 */
function withTempDirs(command: string): string {
  if (command.includes("TMPDIR")) return command;
  const fresh = path.join(os.tmpdir(), "mktemp-d");
  return command
    .replace(
      /^\s*pushd\s+("?)\$\(mktemp -d\)\1(?=(\s*>\s*\/dev\/null)?\s*(;|&&|\n)\s*cp(?: +-[aprRf]+)*(?: +[\w./][\w./-]*)+\s*$)/,
      () => `pushd ${fresh}`,
    )
    .replace(
      /^\s*mktemp -d \| xargs -I ?\{\} +(cp(?: +-[aprRf]+)*(?: +[\w./{}][\w./{}-]*)+)(?= *(?:$|[;|\n]|&&))/,
      (_, copy) => `mktemp -d | ${copy.replaceAll("{}", fresh)}`,
    );
}

/** *commands* with each loop's condition and body a second time: what it assigns late reaches its earlier commands. */
function withLoops(commands: SimpleCommand[]): (SimpleCommand & { again?: boolean })[] {
  const steps: (SimpleCommand & { again?: boolean })[] = [];
  let open = 0;
  let start: number | null = null;
  for (const command of commands) {
    const { words } = command;
    const program = words.findIndex((w) => !SHELL_KEYWORDS.has(w));
    const keywords = program < 0 ? words : words.slice(0, program);
    if (open === 0 && keywords.some((w) => w === "while" || w === "until")) start = steps.length;
    if (words[0] === "do" && open++ === 0) start ??= steps.length;
    steps.push(command);
    if (words[0] === "done" && open > 0 && --open === 0) {
      steps.push(...steps.slice(start ?? 0).map((step) => ({ ...step, again: true })));
      start = null;
    }
  }
  return steps;
}

/** *args* with the files xargs adds, when *prefix* runs it: at the end, or in place of `-I`'s placeholder. */
function xargsFilled(prefix: string[], args: string[]): string[] {
  if (!prefix.includes("xargs")) return args;
  const option = /^(?:-[0prtx]*[Ii]|--replace=?)(.*)$/;
  const n = prefix.findIndex((w) => option.test(w));
  // Twice: xargs may add a source and a destination.
  if (n < 0) return [...args, XARGS_FILES, XARGS_FILES];
  const mark = option.exec(prefix[n])?.[1] || (prefix[n].endsWith("I") && prefix[n + 1]) || "{}";
  // In a script (`sh -c 'echo x > {}'`) it counts as a file in the cwd: an unknown redirect target would pass.
  return args.map((a) => a.split(mark).join(/[\s>]/.test(a) ? `./${XARGS_FILES}` : XARGS_FILES));
}

/** Where `cp` or `mv` writes, or null when *args* name no destination. */
function copyTarget(args: string[]): string | null {
  const long = args.find((a) => a.startsWith("--target-directory="));
  if (long) return long.slice(long.indexOf("=") + 1);
  const t = args.findIndex((a) => /^(-[A-Za-z]*t|--target-directory)$/.test(a));
  if (t >= 0) return args[t + 1] ?? null;
  const attached = args.find((a) => /^-[abdfHiLlnPpRrsTuvx]*t./.test(a));
  if (attached) return attached.slice(attached.indexOf("t") + 1);
  const files = args.filter(
    (a, n) => !a.startsWith("-") && !/^(-[A-Za-z]*S|--suffix)$/.test(args[n - 1] ?? ""),
  );
  return files.length > 1 ? files[files.length - 1] : null;
}

function copyDeny(name: string, args: string[], cwd: string | null): string | null {
  const target = copyTarget(args);
  if (!target) return null;
  // A file xargs fills in counts as one in the cwd, as for `sed -i`.
  const to = target.startsWith(XARGS_FILES) ? `./${target}` : target;
  const dest = resolveWord(to, cwd);
  // The destination may be a folder, the worktree's own included: check a file inside it.
  if (!dest || !inCodeWorktree(path.join(dest, "file"))) return null;
  const reason = to.startsWith(`./${XARGS_FILES}`) ? unresolvedReason : editReason;
  return reason(`\`${name}\` to`, target);
}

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

function commandDeny(
  raw: string[],
  cwd: string | null,
  depth: number,
  fill: (word: string) => string,
): string | null {
  const words = plainWrappers(raw);
  const k = programAt(words);
  if (k < 0 || depth > 4) return null;
  // `command -v cp mv` looks the names up and runs nothing. Not after a wrapper: `env -u command -v cp x y` copies.
  const first = words.findIndex((w) => !SHELL_KEYWORDS.has(w));
  if (words[first] === "command" && /^-p?[vV]$/.test(words[first + 1] ?? "")) return null;
  const name = path.posix.basename(words[k]);
  const args = xargsFilled(words.slice(0, k), words.slice(k + 1));
  if (name === "git") return gitDeny(args, cwd);
  if (name === "docker") return dockerDeny(args, fill, (w) => resolveWord(fill(w), cwd));
  if (name === "eval") return editDeny(args.join(" "), cwd, depth + 1, fill);
  const script = shellScript(name, args);
  if (script !== null) return editDeny(script, cwd, depth + 1, fill);
  if (name === "find") {
    const x = args.findIndex((a) => EXEC_OPTIONS.get("find")?.test(a));
    const end = args.findIndex((a, n) => n > x && /^[;+]$/.test(a));
    const found = args.slice(x + 1, end < 0 ? undefined : end);
    return x < 0
      ? null
      : commandDeny(
          found.map((a) => a.split("{}").join(path.join(args[0], "{}"))),
          cwd,
          depth + 1,
          fill,
        );
  }
  if (name === "cp" || name === "mv") return copyDeny(name, args, cwd);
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
  if (file === undefined) return null;
  const reason = resolveWord(file, cwd) === null ? unresolvedReason : editReason;
  return reason(name === "perl" ? "`perl -i` on" : "`sed -i` on", file);
}

/** A shell's folder, null when unknown, and the ones `pushd` left for `popd`. */
export interface Dirs {
  cwd: string | null;
  stack: (string | null)[];
}

/** Where `cd`, `pushd` or `popd` with *args* goes. A `pushd` or `popd` it can't follow counts as staying. */
export function changeDir(name: string, args: string[], { cwd, stack }: Dirs): Dirs {
  if (name === "cd") {
    const to = args.find((a) => !/^-./.test(a)) ?? "~";
    return { cwd: to === "-" ? null : resolveWord(to, cwd), stack };
  }
  if (!args.length) {
    // `popd` goes back to the last folder; `pushd` alone swaps with it.
    if (!stack.length) return { cwd, stack };
    const rest = stack.slice(0, -1);
    return { cwd: stack[stack.length - 1], stack: name === "popd" ? rest : [...rest, cwd] };
  }
  const to = /^[-+]/.test(args[0]) || args[0].includes("$") ? null : resolveWord(args[0], cwd);
  return name === "popd" || to === null ? { cwd, stack } : { cwd: to, stack: [...stack, cwd] };
}

/** Why the shell line *command*, run in *start*, is refused, or null to allow it. */
export function editDeny(
  command: string,
  start: string | null,
  depth = 0,
  outer = (word: string) => word,
): string | null {
  const reason = lineDeny(command, start, depth, outer, false);
  // A second walk, not a changed first one: an `eval` that never runs must not hide the value set before it.
  return reason ?? (/\beval\b/.test(command) ? lineDeny(command, start, depth, outer, true) : null);
}

/** One walk over *command*; with *evals*, what an `eval` assigns holds for the commands after it. */
function lineDeny(
  command: string,
  start: string | null,
  depth: number,
  outer: (word: string) => string,
  evals: boolean,
): string | null {
  let dirs = new Map<Scope, Dirs>();
  let afterLoop: typeof dirs | null = null;
  const dirsOf = (s: Scope): Dirs =>
    dirs.get(s) ?? (s.parent ? dirsOf(s.parent) : { cwd: start, stack: [] });
  const vars = new Vars(outer);
  // An inner script can't see what the outer command set, such as TMPDIR.
  const line = depth === 0 ? withTempDirs(command) : command;
  for (const step of withLoops(simpleCommands(line))) {
    const { words: raw, writes, scope, again } = step;
    if (again && !afterLoop) {
      // The second time round moves on a copy, so the commands after the loop see one round's moves.
      const here = dirsOf(scope);
      afterLoop = dirs;
      dirs = new Map([[scope, here]]);
    } else if (!again && afterLoop) {
      dirs = afterLoop;
      afterLoop = null;
    }
    const { cwd } = dirsOf(scope);
    const words = raw.map((w) => vars.expand(w, scope));
    const target = writes
      .map((w) => vars.expand(w, scope))
      .find((w) => inCodeWorktree(resolveWord(w, cwd)));
    if (target !== undefined) return editReason("A shell redirect into", target);
    const k = programAt(words);
    // The second time round, a loop's variables already hold what its body left in them.
    if (!again) vars.assign(words, scope);
    if (!again && evals && words[k] === "eval")
      for (const inner of simpleCommands(words.slice(k + 1).join(" ")))
        vars.assign(inner.words, scope);
    if (/^(cd|pushd|popd)$/.test(words[k] ?? "")) {
      dirs.set(scope, changeDir(words[k], words.slice(k + 1), dirsOf(scope)));
      continue;
    }
    const reason = commandDeny(words, cwd, depth, (w) => vars.expand(w, scope));
    if (reason) return reason;
  }
  return null;
}
