/**
 * Refuses a workspace session's direct read of the person's `~/.werkmeister` and names what to use instead
 * (SW-1641). The rule was only text, and runs broke it. Called by the agent-state hook, the one that sees every
 * tool: pr-guard sees Bash alone. `infra/` stays readable, since the generated werkmeister-context.md points there,
 * and so does the standards folder (`standards/` by default), which every stage contract sends a run to.
 *
 * A steer, not a boundary: a script, `docker exec`, a path in a variable or a program not listed still reads.
 * `werkmeister` commands read the folder as part of their work and pass, `machine config` (secrets masked) included.
 */

import * as os from "node:os";
import * as path from "node:path";

import { sandboxHome, standardsDirPath } from "./config.js";
import { changeDir, type Dirs, plainWrappers, resolveWord } from "./edit_guard.js";
import { SHELL_TOOLS } from "./pr_guard.js";
import {
  EXEC_OPTIONS,
  programAt,
  type Scope,
  SHELL_KEYWORDS,
  shellScript,
  simpleCommands,
} from "./shell_scan.js";

// Their first operand is a pattern or a script, not a file. Not jq and yq: `yq <file>` and `jq <program file> -f`.
const PATTERN_FIRST = new Set("grep egrep fgrep rg sed gsed awk gawk".split(" "));
const READERS = new Set([
  ...PATTERN_FIRST,
  ..."jq yq cat bat head tail less more nl tac ls tree find stat file wc diff cmp sort uniq cut cp rsync".split(
    " ",
  ),
]);
// Options whose value is the next word, so that word is no operand. `-T` takes one in rg, not in grep. A letter
// that takes a value ends a bundle: in `-tconfig` the value is attached.
const GREP_VALUED = "ABCDdefm";
const VALUED = new Map([
  ...["grep", "egrep", "fgrep"].map((name) => [name, GREP_VALUED] as const),
  ["rg", "ABCEMTdefgjmrt"],
  ["sed", "efil"],
  ["gsed", "efil"],
  ["awk", "Fefv"],
  ["gawk", "Fefv"],
]);
const GREP_VALUE_OPTION =
  /^(-[^-ABCDdefm]*[ABCm]|--(include|exclude|exclude-dir|max-count|((after|before)-)?context))$/;
const RG_VALUE_OPTION =
  /^(-[^-ABCEMTdefgjmrt]*[ABCMTgjmrt]|--(type|type-not|i?glob|replace|sort|threads|colors?|max-(count|columns)|((after|before)-)?context))$/;
const RECURSIVE = /^(-[A-Za-z]*[rR][A-Za-z]*|--(dereference-)?rec[a-z]*)$/;
const HOME_WORD = /^(~|\$HOME|\$\{HOME\})(?=\/|$)/;
// These only print or search their stdin, so a here-string's text names no file to them.
const TEXT_READER = /^(cat|grep|egrep|fgrep|rg|jq)$/;
// Only as the whole line, so the HOME can't reach another command: `HOME=x bash <<'EOF'`, its body, `EOF`. Under /tmp,
// since another path may name the person's folder (`/proc/self/root/…`), and not zsh, whose `${HOME::=x}` assigns.
const HOME_HEREDOC =
  /^\s*(HOME=\/tmp\/(?:(?!\.\.)[\w./-])+)\s+(?:ba|da)?sh\s*<<\s*(['"]?)(\w+)\2[ \t]*\n([\s\S]*?)\n\3\s*$/;

// They neither change HOME nor start a shell without it. A list of the commands that do would never be complete.
const KEEPS_HOME = /^(cat|grep|rg|jq|head|tail|wc|ls|cd|pwd|echo|mkdir|true|werkmeister|w9r)$/;
const RG_SHORT = new RegExp(`^-([^-${VALUED.get("rg")}][^${VALUED.get("rg")}]*)`);

/** Whether rg searches dot folders, which it skips unless told not to: by `-.`, or by `-u` twice in any words. */
function rgHidden(args: string[]): boolean {
  const flags = args
    .map((a) => (a === "--unrestricted" ? "u" : (RG_SHORT.exec(a)?.[1] ?? "")))
    .join("");
  return args.includes("--hidden") || /\.|u.*u/.test(flags);
}

/** Matches the option that gives *name* its pattern or script, up to a value attached to it (`-etoken`). */
function scriptOption(name: string): RegExp {
  const flag = `(?![${VALUED.get(name) ?? ""}])[A-Za-z0-9.]`;
  return new RegExp(`^(-(${flag})*[ef]|--(regexp|expression|file)(?==|$))`);
}

/** `find`'s paths: the words before its first test (`-name …`), after the options that may come first. */
function findPaths(args: string[]): string[] {
  let i = 0;
  while (/^-([HLP]|O\d|D)$/.test(args[i] ?? "")) i += args[i] === "-D" ? 2 : 1;
  const rest = args.slice(i);
  const test = rest.findIndex((a) => /^[-(!]/.test(a));
  return test < 0 ? rest : rest.slice(0, test);
}

/** The files that *name* reads, if it is a reader. */
function operands(name: string, args: string[]): string[] {
  if (!READERS.has(name)) return [];
  const grep = /grep$/.test(name);
  let files = args.filter((a) => !a.startsWith("-"));
  if (name === "find") files = findPaths(args);
  else if (PATTERN_FIRST.has(name)) {
    const script = scriptOption(name);
    const takesNext = (a = "") =>
      script.exec(a)?.[0] === a ||
      (grep && GREP_VALUE_OPTION.test(a)) ||
      (name === "rg" && RG_VALUE_OPTION.test(a));
    files = args.filter((a, n) => !a.startsWith("-") && !takesNext(args[n - 1]));
    if (!args.some((a) => a === "--files" || script.test(a))) files = files.slice(1);
  }
  const readsCwd =
    /^(ls|tree|find|rg)$/.test(name) || (grep && args.some((a) => RECURSIVE.test(a)));
  return files.length || !readsCwd ? files : ["."];
}

const within = (dir: string, file: string) => path.relative(dir, file).split(path.sep)[0] !== "..";

// The default folder too: a scratch WERKMEISTER_CONFIG_FILE leaves the person's secrets there.
const homeDirs = () => [sandboxHome(), resolveWord("~/.werkmeister", null) ?? ""];

/** Whether a search through all of *folder* reaches the home folder. */
const holdsHome = (folder: string | null) =>
  folder !== null && homeDirs().some((dir) => within(folder, dir));

function inHome(file: string | null): boolean {
  if (!file) return false;
  return homeDirs().some((dir) => {
    if (!within(dir, file)) return false;
    // A standards folder counts only below the home: one that holds it would excuse the secrets.
    const readable = [path.join(dir, "infra"), standardsDirPath()];
    return !readable.some((r) => r !== dir && within(dir, r) && within(r, file));
  });
}

/** Where a command runs and what its `~` stands for; null when the line doesn't say. */
interface Place {
  cwd: string | null;
  home: string | null;
  /** The folders `pushd` left, or null for a walk that ignores `popd`. */
  stack: Dirs["stack"] | null;
  /** Whether a heredoc fed to `HOME=x bash` runs with that HOME in this walk, or with the outer shell's. */
  fedHome?: boolean;
}

function resolveAt(word: string, { cwd, home }: Place): string | null {
  const ref = HOME_WORD.exec(word);
  if (ref) return home && path.join(home, word.slice(ref[0].length));
  return resolveWord(word, cwd);
}

/** The paths that *word*'s brace lists name (`a/{b,../c}`), and *word* itself. */
function bracePaths(word: string): string[] {
  const paths = [word];
  // shortcut: a word of 4096 characters and 1000 paths, since each list multiplies them and a here-string can be a
  // whole file; raise them if agents write longer lists.
  for (let n = 0; n < paths.length && paths.length < 1000 && word.length <= 4096; n++) {
    const [, before, list, after] = /^([\s\S]*?)\{([^{}]*,[^{}]*)\}([\s\S]*)$/.exec(paths[n]) ?? [];
    for (const part of list?.split(",") ?? []) paths.push(before + part + after);
  }
  return paths;
}

/** Whether *word* names a path in the home folder or, for a search that goes *deep*, one that holds it. */
const reachesHome = (word: string, at: Place, deep = false) =>
  bracePaths(word)
    .map((p) => resolveAt(p, at))
    .some((file) => inHome(file) || (deep && holdsHome(file)));

/** Where `cd`, `pushd` or `popd` with *args* goes from *at*. */
function moved(name: string, args: string[], at: Place): Pick<Place, "cwd" | "stack"> {
  if (at.stack) {
    // An unknown folder gets a stand-in path, so that its `popd` still pairs up. It is no folder to resolve against.
    const unknown = "/unknown";
    const known = (a: string) => (resolveAt(a, at) ?? unknown).replaceAll("$", "_");
    const dirs = args[0] === "--" ? args.slice(1) : args;
    const to = (dirs.length || name !== "cd" ? dirs : ["~"]).map((a) =>
      /^[-+]/.test(a) ? a : known(a),
    );
    const next = changeDir(name, to, { cwd: at.cwd, stack: at.stack });
    return next.cwd === unknown ? { ...next, cwd: null } : next;
  }
  if (name === "popd") return at;
  const to = args.find((a) => !/^-./.test(a)) ?? "~";
  return { cwd: to === "-" ? null : resolveAt(to, at), stack: null };
}

/** The HOME that *words* assign, or *at*'s own. */
function assignedHome(words: string[], at: Place): string | null {
  const word = words.filter((w) => w.startsWith("HOME=")).pop();
  return word === undefined ? at.home : resolveAt(word.slice("HOME=".length), at);
}

/** The HOME for the commands after this one: `HOME=x` alone or `export HOME=x` moves it, `HOME=x cmd` doesn't. */
function nextHome(words: string[], k: number, at: Place): string | null {
  const assigns =
    k < 0
      ? words.every((w) => SHELL_KEYWORDS.has(w) || /^[A-Za-z_]\w*=/.test(w)) // not `env HOME=x`
      : /^(export|declare|typeset)$/.test(words[k]);
  return assigns ? assignedHome(words, at) : at.home;
}

/** The first path under `~/.werkmeister` that one command of the shell line *line* reads, or null. */
function commandRead(raw: string[], at: Place, depth: number, line: string): string | null {
  const words = plainWrappers(raw);
  const k = programAt(words);
  if (k < 0 || depth > 4) return null;
  const name = path.posix.basename(words[k]);
  const args = words.slice(k + 1);
  if (name === "eval") return shellRead(args.join(" "), at, depth + 1);
  const script = shellScript(name, args);
  if (script !== null) {
    // `HOME=x sh -c '…'` moves it for the script. Outside single quotes the outer shell fills `$HOME` in first; the
    // scanner drops the quotes, so look for them in the line. An escaped `\$HOME` in double quotes is misread.
    const { home } = at;
    const filled =
      home && !line.includes(`'${script}'`)
        ? script.replace(/\$HOME\b|\$\{HOME\}/g, () => home)
        : script;
    return shellRead(filled, newShell(words.slice(0, k), at), depth + 1);
  }
  if (name === "find") {
    for (const [x, arg] of args.entries()) {
      if (!EXEC_OPTIONS.get("find")?.test(arg)) continue;
      const end = args.findIndex((a, n) => n > x && /^[;+]$/.test(a));
      const hit = commandRead(args.slice(x + 1, end < 0 ? undefined : end), at, depth + 1, line);
      if (hit) return hit;
    }
  }
  const goesDeep =
    name === "rg" ? rgHidden(args) : /grep$/.test(name) && args.some((a) => RECURSIVE.test(a));
  // Not in the walk that ignores `popd`: it would search the wrong folder.
  const deep = at.stack !== null && goesDeep;
  return operands(name, args).find((w) => reachesHome(w, at, deep)) ?? null;
}

/** The place of a shell that *prefix* (`HOME=x`) starts from *at*: it has a folder stack of its own. */
const newShell = (prefix: string[], at: Place): Place => ({
  ...at,
  home: assignedHome(prefix, at),
  stack: at.stack && [],
});

/** The first path under `~/.werkmeister` that the shell line *command* reads, or null. */
function shellRead(command: string, start: Place, depth = 0): string | null {
  const [, prefix, quote, delim, body] = HOME_HEREDOC.exec(command) ?? [];
  // The outer shell fills in an unquoted body first, and a body that holds the delimiter ends early.
  const wholeBody = prefix && (quote || !/[$`\\]/.test(body)) && !body.split("\n").includes(delim);
  // `${NAME}` only reads; other `${…}` forms can assign, or run a command in this shell (`${ HOME=x; }`, bash 5.3).
  // A backslash can split the `${` over two lines.
  const plain = wholeBody && !/\\|\$\{(?!\w+\})/.test(body);
  if (plain && simpleCommands(body).every(({ words }) => KEEPS_HOME.test(words[0] ?? "")))
    return shellRead(body, newShell([prefix], start), depth + 1);
  const commands = simpleCommands(command);
  // Alone on the line: a pipe, a loop, xargs or `f=$(…)` could still open the file that the text names.
  const isText =
    depth === 0 &&
    commands.length === 1 &&
    TEXT_READER.test(commands[0].words[0]) &&
    !command.replaceAll("<<<", "").includes("<");
  const places = new Map<Scope, Place>();
  const placeOf = (scope?: Scope): Place => {
    if (!scope) return start;
    const known = places.get(scope);
    if (known) return known;
    const at = placeOf(scope.parent);
    const shell = at.fedHome && scope.fedTo;
    return shell ? newShell(shell.slice(0, programAt(shell)), at) : at;
  };
  for (const { words, reads, scope } of commands) {
    const at = placeOf(scope);
    const hit =
      (isText ? undefined : reads.find((w) => reachesHome(w, at))) ??
      commandRead(words, at, depth, command);
    if (hit) return hit;
    const k = programAt(words);
    const moves = /^(cd|pushd|popd)$/.test(words[k] ?? "");
    const { cwd, stack } = moves ? moved(words[k], words.slice(k + 1), at) : at;
    places.set(scope, { ...at, cwd, stack, home: nextHome(words, k, at) });
  }
  return null;
}

/** The path under `~/.werkmeister` that a Read, Grep, Glob or LS call names, or null. */
function toolRead(tool: string, args: Record<string, unknown>, cwd: string): string | null {
  // OpenCode sends lower-case names and `filePath`.
  const kind = tool.toLowerCase();
  if (!/^(read|grep|glob|ls|list)$/.test(kind)) return null;
  const word = (key: string) => (typeof args[key] === "string" ? (args[key] as string) : "");
  const file = word("file_path") || word("filePath") || word("path");
  const base = file ? resolveWord(file, cwd) : cwd;
  if ((file && inHome(base)) || (kind === "grep" && holdsHome(base))) return file || cwd;
  const pattern = kind === "glob" ? word("pattern") : kind === "grep" ? word("glob") : "";
  const at = { cwd: base, home: os.homedir(), stack: null };
  return pattern && reachesHome(pattern, at) ? pattern : null;
}

/** The path that the shell line *command*, run in *cwd*, reads under `~/.werkmeister`, or null. */
function lineRead(command: string, cwd: string): string | null {
  const at = { cwd, home: os.homedir() };
  // With and without `popd`: one that never runs (`false && popd`) must not hide the folder it would leave. With
  // each HOME that a heredoc's body may run with: a body that changes HOME can bring the person's own back.
  for (const stack of [null, []])
    for (const fedHome of command.includes("<<") ? [false, true] : [false]) {
      const hit = shellRead(command, { ...at, stack, fedHome });
      if (hit) return hit;
    }
  return null;
}

/** Why this PreToolUse input is refused, or null to allow it. The caller has checked that it runs in a workspace. */
export function homeReadDeny(input: Record<string, any>): string | null {
  if (input["hook_event_name"] !== "PreToolUse") return null;
  const cwd = String(input["cwd"] || process.cwd());
  const tool = String(input["tool_name"] ?? "");
  const args = input["tool_input"] ?? {};
  const hit = SHELL_TOOLS.has(tool)
    ? lineRead(String(args["command"] ?? ""), cwd)
    : toolRead(tool, args, cwd);
  return (
    hit &&
    `Reading \`${hit}\` is refused: a workspace session may not read the person's own \`~/.werkmeister\`. ` +
      "Use the repo's own `.werkmeister/services.yaml`, `werkmeister project list` or `werkmeister machine config` " +
      "(it masks secrets), or ask the person."
  );
}
