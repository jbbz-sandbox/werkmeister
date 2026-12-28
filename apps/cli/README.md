# werkmeister

The CLI of Werkmeister, a human-gated software factory: run many isolated
feature environments side by side (12 slots by default, and you can raise it),
each with its own containers, ports, and ingress hostnames.

## Quick start

```sh
pnpm install
pnpm run build
./werkmeister --help
```

`./werkmeister` (alias `./w9r`) resolves a node runtime
(WERKMEISTER_NODE → PATH → newest nvm → Homebrew or installer node) and execs
`dist/main.js`. `werkmeister internal gate` bypasses the CLI import chain via
`dist/lib/gate.js` for a fast PreToolUse cold start.

## Tab completion

`werkmeister __complete` answers bash's `complete -C` protocol (COMP_LINE/COMP_POINT
in, candidates on stdout), so both shells share one code path and there is no
generated completion script to keep in sync — candidates come off the commander
program itself.

`werkmeister machine setup` installs it into `~/.zshrc` as a managed block (idempotent;
re-running replaces its own block and nothing else). To wire it up by hand, or
in bash, which setup does not touch:

```sh
autoload -Uz compinit && compinit          # zsh only; skip if your rc runs it
autoload -Uz +X bashcompinit && bashcompinit
complete -C 'werkmeister __complete' werkmeister
```

Completes subcommand names, a command's long flags, and any positional as a
feature name (`infra` plus the workspaces under the workspaces root).

## Layout

- `src/main.ts` — commander program (subcommand registry + dispatch)
- `src/commands/` — one module per subcommand (`run(args)` entrypoints)
- `src/lib/` — shared logic
- `apps/cli/infra/`, `bin/` — runtime data the CLI consumes as-is
- `CONVENTIONS.md` — the code conventions used throughout

## Notes

- CLI parsing is commander; templates in `apps/cli/infra/templates/*.njk` render through
  nunjucks with a small compat layer (`{% do %}`, dict truthiness,
  `map(attribute=…)`) so they stay shared verbatim with other consumers
- `werkmeister internal mcp` runs the stdio proxy to the MCP daemon. Its source is
  `apps/werkmeister-mcp`, bundled into `dist/mcp-proxy.js` (proxy) and `dist/mcp.js`
  (daemon) by `esbuild.mjs` so it ships in the npm
  package. `werkmeister internal dashboard` runs the localhost workspaces dashboard from
  `apps/werkmeister-dashboard`, bundled the same way into `dist/dashboard.js` with its
  pages (`dist/*.html`) copied in beside it
- interactive prompts and process-spawn edges are async (`run()` is
  `async` throughout); core logic stays synchronous
