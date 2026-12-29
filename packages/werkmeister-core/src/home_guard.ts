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
import { resolveWord } from "./edit_guard.js";
import { SHELL_TOOLS } from "./pr_guard.js";
import {
  EXEC_OPTIONS,
  programAt,
  type Scope,
  SHELL_KEYWORDS,
  shellScript,
  simpleCommands,
} from "./shell_scan.js";

// Their first operand is a pattern or a script, not a file.
const PATTERN_FIRST = new Set("grep egrep fgrep rg sed gsed awk gawk jq yq".split(" "));
const READERS = new Set([
  ...PATTERN_FIRST,
  ..."cat bat head tail less more nl tac ls tree find stat file wc diff cmp sort uniq cut cp rsync".split(
    " ",
  ),
]);
// Options whose value is the next word, so that word is no operand. `-T` takes one in rg, not in grep. A letter
// that takes a value ends a bundle: in `-tconfig` the value is attached.
const VALUE_OPTION = /^(-[A-Za-z]*[ef]|--(regexp|expression|file))$/;
const GREP_VALUE_OPTION =
  /^(-[^-ABCDdefm]*[ABCm]|--(include|exclude|exclude-dir|max-count|((after|before)-)?context))$/;
const RG_VALUE_OPTION =
  /^(-[^-ABCEMTdefgjmrt]*[ABCMTgjmrt]|--(type|type-not|i?glob|replace|sort|threads|max-(count|columns)|((after|before)-)?context))$/;
const NO_PATTERN_OPERAND = /^(-[A-Za-z]*[ef]|--files|--(regexp|expression|file)(=[\s\S]*)?)$/;
const RECURSIVE = /^(-[A-Za-z]*[rR][A-Za-z]*|--recursive)$/;
const HOME_WORD = /^(~|\$HOME|\$\{HOME\})(?=\/|$)/;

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
    const options = [VALUE_OPTION];
    if (grep) options.push(GREP_VALUE_OPTION);
    if (name === "rg") options.push(RG_VALUE_OPTION);
    files = args.filter(
      (a, n) => !a.startsWith("-") && !options.some((o) => o.test(args[n - 1] ?? "")),
    );
    if (!args.some((a) => NO_PATTERN_OPERAND.test(a))) files = files.slice(1);
  }
  const readsCwd =
    /^(ls|tree|find|rg)$/.test(name) || (grep && args.some((a) => RECURSIVE.test(a)));
  return files.length || !readsCwd ? files : ["."];
}

const within = (dir: string, file: string) => path.relative(dir, file).split(path.sep)[0] !== "..";

function inHome(file: string | null): boolean {
  if (!file) return false;
  // The default folder too: a scratch WERKMEISTER_CONFIG_FILE leaves the person's secrets there.
  return [sandboxHome(), resolveWord("~/.werkmeister", null) ?? ""].some((dir) => {
    if (!within(dir, file)) return false;
    // A standards folder counts only below the home: one that holds it would excuse the secrets.
    const readable = [path.join(dir, "infra"), standardsDirPath()];
    return !readable.some((r) => r !== dir && within(dir, r) && within(r, file));
  });
}

/** *scope*'s value in *map*, else the nearest parent's, else *start*. */
function inherited<T>(map: Map<Scope, T>, scope: Scope, start: T): T {
  for (let s: Scope | undefined = scope; s; s = s.parent) {
    const value = map.get(s);
    if (value !== undefined) return value;
  }
  return start;
}

/** Where a command runs and what its `~` stands for; null when the line doesn't say. */
interface Place {
  cwd: string | null;
  home: string | null;
}

function resolveAt(word: string, { cwd, home }: Place): string | null {
  const ref = HOME_WORD.exec(word);
  if (ref) return home && path.join(home, word.slice(ref[0].length));
  return resolveWord(word, cwd);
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
function commandRead(words: string[], at: Place, depth: number, line: string): string | null {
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
    const inner = { ...at, home: assignedHome(words.slice(0, k), at) };
    return shellRead(filled, inner, depth + 1);
  }
  if (name === "find") {
    for (const [x, arg] of args.entries()) {
      if (!EXEC_OPTIONS.get("find")?.test(arg)) continue;
      const end = args.findIndex((a, n) => n > x && /^[;+]$/.test(a));
      const hit = commandRead(args.slice(x + 1, end < 0 ? undefined : end), at, depth + 1, line);
      if (hit) return hit;
    }
  }
  return operands(name, args).find((w) => inHome(resolveAt(w, at))) ?? null;
}

/** The first path under `~/.werkmeister` that the shell line *command* reads, or null. */
function shellRead(command: string, start: Place, depth = 0): string | null {
  const places = new Map<Scope, Place>();
  for (const { words, reads, scope } of simpleCommands(command)) {
    const at = inherited(places, scope, start);
    const hit =
      reads.find((w) => inHome(resolveAt(w, at))) ?? commandRead(words, at, depth, command);
    if (hit) return hit;
    const k = programAt(words);
    let cwd = at.cwd;
    if (words[k] === "cd" || words[k] === "pushd") {
      const to = words.slice(k + 1).find((a) => !/^-./.test(a)) ?? "~";
      cwd = to === "-" ? null : resolveAt(to, at);
    }
    places.set(scope, { cwd, home: nextHome(words, k, at) });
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
  if (file && inHome(base)) return file;
  const pattern = kind === "glob" ? word("pattern") : kind === "grep" ? word("glob") : "";
  return pattern && inHome(resolveWord(pattern, base)) ? pattern : null;
}

/** Why this PreToolUse input is refused, or null to allow it. The caller has checked that it runs in a workspace. */
export function homeReadDeny(input: Record<string, any>): string | null {
  if (input["hook_event_name"] !== "PreToolUse") return null;
  const cwd = String(input["cwd"] || process.cwd());
  const tool = String(input["tool_name"] ?? "");
  const args = input["tool_input"] ?? {};
  const hit = SHELL_TOOLS.has(tool)
    ? shellRead(String(args["command"] ?? ""), { cwd, home: os.homedir() })
    : toolRead(tool, args, cwd);
  return (
    hit &&
    `Reading \`${hit}\` is refused: a workspace session may not read the person's own \`~/.werkmeister\`. ` +
      "Use the repo's own `.werkmeister/services.yaml`, `werkmeister project list` or `werkmeister machine config` " +
      "(it masks secrets), or ask the person."
  );
}
