/** How a script runs in a tmux pane, shared by the launcher and the build handover (SW-1708). */
import { shellQuote } from "./tool_bins.js";

/** tmux runs #(...) in a session name as a shell command, and turns . and : into _ itself. */
export const tmuxSessionName = (name: string) => name.replace(/[^A-Za-z0-9_-]/g, "_");

/**
 * The pane command for *script*. A tmux pane gets the tmux server's environment, maybe another Claude session's,
 * so its CLAUDE* variables are dropped; the login profile is then read as Terminal does, this process's PATH first.
 */
export function tmuxShell(script: string): string[] {
  const clear =
    'for v in $(compgen -e CLAUDE); do [ "$v" = CLAUDE_CODE_PLUGIN_DIRS ] || unset "$v"; done';
  // A failed command leaves a shell open with its error on screen, as a Terminal window does; 130 is a person's Ctrl-C.
  const login = `PATH=${shellQuote(process.env.PATH ?? "")}:$PATH; { ${script}; } || [ $? = 130 ] || exec bash -l`;
  // shortcut: tmux refuses a command over about 16 KB, so a very long prompt fails to open; pass it in a file then.
  return ["bash", "-c", `${clear}; exec bash -lc "$1"`, "werkmeister", login];
}
