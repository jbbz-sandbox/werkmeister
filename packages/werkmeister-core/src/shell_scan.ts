/**
 * The shell-line scanner the Bash hooks share (agent_state.ts, edit_guard.ts).
 * Builtins only: both run on every Bash call.
 */

import * as path from "node:path";

export const SHELL_KEYWORDS = new Set([
  "{",
  "}",
  "!",
  "if",
  "then",
  "do",
  "else",
  "elif",
  "while",
  "until",
]);
// Run the word after them (and their `-x`/numeric arguments) as the program.
const WRAPPERS = new Set([
  "env",
  "time",
  "command",
  "exec",
  "nohup",
  "sudo",
  "nice",
  "timeout",
  "xargs",
]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash"]);
// Options whose following words are a command the program runs.
export const EXEC_OPTIONS = new Map([
  ["find", /^-(exec|execdir|ok|okdir)$/],
  ["git", /^(-x|--exec)$/],
]);

/** A shell or subshell: a `cd` holds for the commands of its own scope and the scopes inside it. */
export interface Scope {
  parent?: Scope;
  /** For a heredoc's body, the words of the command whose shell runs it (`HOME=x bash`). */
  fedTo?: string[];
}

export interface SimpleCommand {
  words: string[];
  /** Files of its `<` redirects, and a `<<<` here-string's text. */
  reads: string[];
  /** Targets of its output redirects, file descriptors (`2>&1`) left out. */
  writes: string[];
  scope: Scope;
}

/** Index of the program among a simple command's words, past assignments, keywords and wrappers; -1 for none. */
export function programAt(words: string[]): number {
  let k = 0;
  while (k < words.length) {
    if (SHELL_KEYWORDS.has(words[k]) || /^[A-Za-z_]\w*=/.test(words[k])) k++;
    else if (WRAPPERS.has(words[k])) {
      k++;
      // `xargs -I {}`, `timeout -s KILL`, `env -u CI`, `sudo -u root`: the option's value is no program.
      while (k < words.length && /^[-\d]/.test(words[k]))
        k += /^-[IusknLPd]$/.test(words[k]) ? 2 : 1;
    } else return k;
  }
  return -1;
}

/** The script a shell runs from `-c`, or null when *name* is no shell or has none. */
export function shellScript(name: string, args: string[]): string | null {
  const c = SHELLS.has(name) ? args.findIndex((a) => /^-[a-z]*c[a-z]*$/.test(a)) : -1;
  return c >= 0 ? (args[c + 1] ?? "") : null;
}

/**
 * The simple commands a shell line runs, each as its words with quotes removed: one per `&& || ; | &` or
 * newline segment, and per `$(…)`, backtick, `( … )` and heredoc fed to a shell. Quoted text, other heredoc
 * bodies and comments are data, so a commit message or printf naming node runs nothing (SW-1065).
 * shortcut: no `case` patterns, aliases, functions, shells fed on stdin (`… | sh`, `bash <<< …`) or substitutions in
 * an unquoted heredoc's body; a misread command passes, as a held list allows (SW-768). Widen it if agents use those.
 */
export function simpleCommands(s: string): SimpleCommand[] {
  const out: SimpleCommand[] = [];
  new Scan(s, 0, "", out, {}).run();
  return out;
}

/** One scope's scan of *s*, from *i* to *stop* (or the end), into *out*. */
class Scan {
  private words: string[] = [];
  private reads: string[] = [];
  private writes: string[] = [];
  private word: string | null = null;
  private redirect: "" | "in" | "out" = "";
  private heredocs: { delim: string; tabs: boolean; fedTo: string[] | null }[] = [];

  constructor(
    private readonly s: string,
    private i: number,
    private readonly stop: string,
    private readonly out: SimpleCommand[],
    private readonly scope: Scope,
  ) {}

  /** Returns the index past *stop*. */
  run(): number {
    while (this.i < this.s.length) {
      if (this.stop && this.s[this.i] === this.stop) {
        this.endCommand();
        return this.i + 1;
      }
      this.step();
    }
    this.endCommand();
    return this.i;
  }

  private step(): void {
    const { s, i } = this;
    const c = s[i];
    if (c === "\\") {
      if (s[i + 1] !== "\n") this.add(s[i + 1] ?? "");
      this.i += 2;
    } else if (this.singleQuoted()) return;
    else if (c === '"') this.doubleQuoted();
    else if (this.substitution()) return;
    else if (c === "#" && this.word === null) this.i = this.lineEnd();
    else if (s.startsWith("<<", i) && !s.startsWith("<<<", i)) this.heredoc();
    else if (c === "<" || c === ">" || (c === "&" && s[i + 1] === ">")) this.redirection();
    else if (this.arithmetic(0)) return;
    else if (c === "(") {
      this.endCommand();
      this.nested(1, ")");
    } else if (c === "\n") {
      this.endCommand();
      this.i++;
      for (const h of this.heredocs.splice(0)) this.heredocBody(h);
    } else if (";&|)".includes(c)) {
      this.endCommand();
      this.i++;
    } else if (c === " " || c === "\t") {
      this.endWord();
      this.i++;
    } else {
      this.add(c);
      this.i++;
    }
  }

  private add(text: string): void {
    this.word = (this.word ?? "") + text;
  }

  private endWord(): void {
    if (this.word === null) return;
    if (!this.redirect) this.words.push(this.word);
    else if (this.redirect === "in") this.reads.push(this.word);
    else if (this.redirect === "out" && this.word && !/^(\d+|-)$/.test(this.word))
      this.writes.push(this.word);
    this.redirect = "";
    this.word = null;
  }

  private endCommand(): void {
    this.endWord();
    const { words, reads, writes, scope } = this;
    if (words.length || reads.length || writes.length)
      this.out.push({ words, reads, writes, scope });
    this.words = [];
    this.reads = [];
    this.writes = [];
    this.redirect = "";
  }

  private lineEnd(): number {
    const nl = this.s.indexOf("\n", this.i);
    return nl < 0 ? this.s.length : nl;
  }

  /** Scans a subshell that opens with *skip* characters and closes with *stop*. */
  private nested(skip: number, stop: string): void {
    this.i = new Scan(this.s, this.i + skip, stop, this.out, { parent: this.scope }).run();
  }

  /** Skips a `((…))` *skip* characters ahead, if there is one: its `>` compares. */
  private arithmetic(skip: number): boolean {
    const from = this.i + skip;
    if (!this.s.startsWith("((", from)) return false;
    let depth = 0;
    for (let k = from; k < this.s.length; k++) {
      if (this.s[k] === "(") depth++;
      else if (this.s[k] === ")" && --depth === 0) {
        if (this.s[k - 1] !== ")") return false; // `((a); b)`: nested subshells
        this.i = k + 1;
        return true;
      }
    }
    return false;
  }

  /** Scans a `$(…)`, `$((…))` or backtick here, if there is one. The word keeps `$()` for the unknown value. */
  private substitution(): boolean {
    const dollar = this.s.startsWith("$(", this.i);
    if (!dollar && this.s[this.i] !== "`") return false;
    this.add("$()");
    if (dollar && this.arithmetic(1)) return true;
    if (dollar) this.nested(2, ")");
    else this.nested(1, "`");
    return true;
  }

  /** Reads a `'…'` or `$'…'` here, if there is one. Only in the second does `\'` not end it. */
  private singleQuoted(): boolean {
    const m = /^(?:'([^']*)|\$'((?:[^'\\]|\\[\s\S])*))'?/.exec(this.s.slice(this.i));
    if (!m) return false;
    this.add(m[1] ?? m[2].replace(/\\([\s\S])/g, (_, e) => (e === "n" ? "\n" : e)));
    this.i += m[0].length;
    return true;
  }

  private doubleQuoted(): void {
    this.add("");
    this.i++;
    while (this.i < this.s.length && this.s[this.i] !== '"') {
      if (this.s[this.i] === "\\") {
        this.add(this.s[this.i + 1] ?? "");
        this.i += 2;
        // Only a substitution inside double quotes runs.
      } else if (!this.substitution()) this.add(this.s[this.i++]);
    }
    this.i++;
  }

  private redirection(): void {
    if (this.word !== null && /^\d+$/.test(this.word)) this.word = null; // the fd of `2>&1`
    this.endWord();
    const op = /^&?[<>&|]+/.exec(this.s.slice(this.i))?.[0] ?? "";
    this.i += op.length;
    if (this.words.includes("[[") && !this.words.includes("]]")) return; // `[[ a > b ]]` compares
    this.redirect = op.includes(">") ? "out" : "in";
  }

  private heredoc(): void {
    this.endWord();
    this.i += 2;
    const tabs = this.s[this.i] === "-";
    if (tabs) this.i++;
    while (this.s[this.i] === " " || this.s[this.i] === "\t") this.i++;
    const m = /^(['"]?)([^\s;&|<>()'"]+)\1/.exec(this.s.slice(this.i));
    if (!m) return;
    const { words } = this;
    const k = programAt(words);
    const code = k >= 0 && SHELLS.has(path.posix.basename(words[k])) && !words.includes("-c");
    this.heredocs.push({ delim: m[2], tabs, fedTo: code ? words : null });
    this.i += m[0].length;
  }

  private heredocBody(h: { delim: string; tabs: boolean; fedTo: string[] | null }): void {
    const body: string[] = [];
    while (this.i < this.s.length) {
      const end = this.lineEnd();
      const line = this.s.slice(this.i, end);
      this.i = end + 1;
      if ((h.tabs ? line.replace(/^\t+/, "") : line) === h.delim) break;
      body.push(line);
    }
    const { fedTo } = h;
    if (fedTo) new Scan(body.join("\n"), 0, "", this.out, { parent: this.scope, fedTo }).run();
  }
}
