/**
 * The rules an unattended run never gets (SW-385: moved out of claude/hooks_gen.ts so the
 * OpenCode adapter shares them). Written in Claude Code's permission syntax; other harnesses
 * translate them.
 */
export const PLUGIN_MCP_PREFIXES = ["mcp__plugin_werkmeister_werkmeister__"];
export const pluginTool = (tool: string) => PLUGIN_MCP_PREFIXES.map((prefix) => `${prefix}${tool}`);

// Every name the CLI answers to. A `Bash(…)` rule is a literal prefix, so a rule
// for one name never matches a call through another: rules written only for
// `werkmeister` left `w9r …` calls unapproved.
export const CLI_NAMES = ["werkmeister", "w9r"];
export const cli = (rule: string) => CLI_NAMES.map((name) => `Bash(${name} ${rule})`);

// Shared infra, other workspaces, the linked CLI and outward-facing acts. Deny
// outranks allow, including a person's broader user-level rule (`Bash(npm:*)`
// in ~/.claude/settings.json). Own-workspace acts a person may approve
// interactively (`close-out`, `workspace-pr`) are left unallowed, not denied.
// shortcut: prefix rules — `npm install foo -g`, an agent-edited test script or a repo's own git
// hook still runs (SW-522); a runner without host mounts is the upgrade if runs need a hard boundary.
// Options of allowed git subcommands that reach past the repo; interactive workspaces get these denies too (SW-912).
export const GIT_OPTION_DENY = [
  // SW-626: diff/log/show write any path with `--output`, and `diff --no-index` reads any. git takes no
  // abbreviation of either; `grep -O` and fetch's `--upload-pack` do (`-lO`, `--open`, `--upl`), so grep isn't
  // allowed and fetch is exact instead. SW-1379: `--output` onto git-rebase-todo is a command `rebase --continue` runs.
  "--output",
  "--no-index",
  // SW-893: add/commit/restore print a `--pathspec-from-file` file's lines in their error; `--pathspec-fr` is its
  // shortest spelling.
  "--pathspec-fr",
  // SW-1379: no space before the flag, so `git diff "--output=x"` is caught too.
  // shortcut: a text match, so a quote inside the word (`--out"put"`) passes; a PreToolUse hook would close it.
].map((flag) => `Bash(git *${flag}*)`);

export const AUTONOMOUS_DENY = [
  // SW-560: the git subcommands a run needs are allowed, and an alias, pager, fsmonitor or hook set through config, or a
  // git-* binary on --exec-path, runs any command. No `* -c *`/`* config *` forms: deny beats allow, and they
  // refuse `git commit -m "fix config"`. SW-626: the allow rules name a subcommand right after `git` or `-C <repo>`, so `-C <dir> -c …` asks.
  "Bash(git -c:*)",
  "Bash(git config:*)",
  ...["--config", "--exec-path", "--template"].flatMap((flag) => [
    `Bash(git ${flag}*)`,
    `Bash(git * ${flag}*)`,
  ]),
  "Bash(git --git-dir*)",
  ...GIT_OPTION_DENY,
  // SW-521: `node` and `python3` run any file with the real HOME. SW-627 dropped the bare segment
  // rules that once allowed a chain's `node --test`; the deny stays for a person's own allow rule.
  "Bash(node:*)",
  "Bash(python3:*)",
  ...[
    "proxy-reload",
    "down",
    "remove",
    "remove-workspace",
    "clean",
    "setup",
    "registry",
    "connect",
    "intercept",
    "notes graduate",
    "up infra",
    "restart infra",
    "stop infra",
    // SW-186's spellings of the same; `workspace:*` became `workspace new`, as a bare
    // `workspace` prefix would also deny `workspace init`.
    "infra proxy-reload",
    "feature down",
    "infra down",
    "feature drop",
    "machine clean",
    "machine setup",
    "infra connect",
    "infra intercept",
    "workspace new",
    "ws new",
    "infra up",
    "infra restart",
    "infra stop",
    "daemon install",
    "daemon uninstall",
    "daemon restart",
    // Prints a token, and --new-token cuts off the person's VS Code (SW-1645).
    "daemon ahp-url",
  ].flatMap((cmd) => cli(`${cmd}:*`)),
  ...["stop", "kill", "rm", "rmi", "compose down", "system prune", "volume rm", "network rm"].map(
    (cmd) => `Bash(docker ${cmd}:*)`,
  ),
  ...["npm", "pnpm"].flatMap((pm) =>
    [
      "publish",
      "link",
      "unlink",
      "install -g",
      "install --global",
      "i -g",
      "i --global",
      "uninstall -g",
      "uninstall --global",
    ].map((cmd) => `Bash(${pm} ${cmd}:*)`),
  ),
  ...["add -g", "add --global", "remove -g", "remove --global"].map((cmd) => `Bash(pnpm ${cmd}:*)`),
  "Bash(gh pr merge:*)",
  // SW-625: the next wake's rules follow these (FEATURE, dev_links, the record), so the agent can't widen them.
  // Only these files: the gate's logs are redirected into .werkmeister/ (pr-rules.md rule 3).
  ...[
    ".env*",
    ".werkmeister/workspace.yml",
    ".werkmeister/claude-permissions.json",
    ".werkmeister/token",
  ].map((f) => `Edit(/${f})`),
  // SW-1460: `.env.<service>` holds secrets.env values; read, they could be copied into a pre-approved `issue create`.
  "Read(/.env.*)",
  // SW-626: a repo's config (fsmonitor, aliases, hooksPath) and hooks run on the allowed git commands.
  "Edit(/.git/**)",
  "Edit(/**/.git/**)",
  ...[
    "kube-switch",
    "up",
    "stop",
    "restart",
    "down",
    "create-workspace",
    "create-workspace-form",
    "pr-approve",
    "ask-pr-review",
    "claude-send",
    "claude-resume",
    "connect",
    "proxy-reload",
    "remove-service",
    "intercept",
  ].flatMap(pluginTool),
];
