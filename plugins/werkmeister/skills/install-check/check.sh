#!/bin/bash
# Check that the global werkmeister CLI, its MCP server and the Claude Code
# plugin all run from the repo checkout. Pass --fix to repair drift; --pull
# first fast-forwards the checkout's main (after a merge or a release), then
# fixes and builds every package, reinstalls a stale VS Code extension, syncs
# the registry and restarts the daemon.
set -uo pipefail

# SW-1316: WERKMEISTER_REPO, else two folders above config.yaml's paths.werkmeister_root (its apps/cli), else ~/repos/werkmeister.
# shortcut: a line-based read like env.sh's below, any key named werkmeister_root matches; use a YAML parser if another block gets one.
cfg="${WERKMEISTER_CONFIG_FILE:-$HOME/.werkmeister/config.yaml}"
root="$(sed -n 's/^[[:space:]]*werkmeister_root:[[:space:]]*//p' "${cfg/#\~/$HOME}" 2>/dev/null | head -1 | tr -d "\"'")"
root="${root/#\~/$HOME}"
REPO="${WERKMEISTER_REPO:-${root:+$(dirname "$(dirname "$root")")}}"
REPO="${REPO:-$HOME/repos/werkmeister}"
CLI="$REPO/apps/cli"
PLUGIN="$REPO/plugins/werkmeister"
SETTINGS="$HOME/.claude/settings.json"
FIX=0; PULL=0
case "${1:-}" in --fix) FIX=1 ;; --pull) FIX=1; PULL=1 ;; esac
drift=0

ok()   { echo "OK    $*"; }
bad()  { echo "DRIFT $*"; drift=1; }

[ -d "$CLI" ] || { echo "ERROR repo CLI not found at $CLI (set WERKMEISTER_REPO)"; exit 2; }

# 0. --pull: main only, nothing uncommitted, fast-forward only; any refusal pulls and builds nothing.
moved=0
if [ $PULL = 1 ]; then
  # SW-1228: a rebuild + registry sync changes contracts under running workspaces; only the root session at a wave's start does it.
  # shortcut: cwd-based, a symlinked cwd isn't resolved; use pwd -P if it bites
  d="$PWD"
  while [ "$d" != / ]; do
    [ -f "$d/.werkmeister/workspace.yml" ] && { echo "ERROR --pull: run from inside a feature workspace ($d); rebuild and registry sync belong to the root session at the start of the next wave; nothing pulled"; exit 2; }
    d="$(dirname "$d")"
  done
  branch="$(git -C "$REPO" symbolic-ref --short HEAD 2>/dev/null)"
  [ "$branch" = main ] || { echo "ERROR --pull: $REPO is on ${branch:-a detached HEAD}, not main; nothing pulled"; exit 2; }
  [ -z "$(git -C "$REPO" status --porcelain --untracked-files=no)" ] || { echo "ERROR --pull: $REPO has uncommitted changes; nothing pulled"; exit 2; }
  before="$(git -C "$REPO" rev-parse --short HEAD)"
  out="$(git -C "$REPO" pull --ff-only -q 2>&1)" || { echo "ERROR --pull: git pull --ff-only failed: $out"; exit 2; }
  after="$(git -C "$REPO" rev-parse --short HEAD)"
  if [ "$before" = "$after" ]; then ok "main is up to date at $after"
  else moved=1; echo "PULL  main $before -> $after (roll back: git -C $REPO checkout $before, then rerun --fix)"; fi
fi

# 0b. SW-974: a dev link off main is drift. Warn only: no fetch, no switch. A squash-merged
# branch counts as merged when merging it into origin/main changes nothing.
if [ $PULL = 0 ]; then
  branch="$(git -C "$REPO" symbolic-ref --short HEAD 2>/dev/null)"
  if [ "$branch" != main ] && git -C "$REPO" rev-parse -q --verify origin/main >/dev/null; then
    if [ "$(git -C "$REPO" merge-tree --write-tree origin/main HEAD 2>/dev/null)" = "$(git -C "$REPO" rev-parse 'origin/main^{tree}')" ]; then
      state="already on origin/main"
    else
      n="$(git -C "$REPO" rev-list --count origin/main..HEAD)"
      state="$n commit$([ "$n" = 1 ] || echo s) not on origin/main"
    fi
    bad "$REPO is on ${branch:-a detached HEAD}, not main ($state)"
  fi
fi

# 1. CLI binaries on PATH resolve into the repo
for bin in werkmeister w9r; do
  path="$(command -v "$bin" 2>/dev/null || true)"
  real="$([ -n "$path" ] && readlink -f "$path")"
  if [ "$real" = "$CLI/$bin" ]; then ok "$bin -> $real"
  else bad "$bin -> ${real:-<not on PATH>} (want $CLI/$bin)"; cli_drift=1; fi
done
if [ "${cli_drift:-0}" = 1 ] && [ $FIX = 1 ]; then
  echo "FIX   npm rm -g werkmeister && npm link ($CLI)"
  npm rm -g werkmeister >/dev/null 2>&1
  (cd "$CLI" && npm link >/dev/null) || echo "ERROR npm link failed"
fi

# 2. dist is not older than the source it bundles (CLI src + workspace packages)
newer="$(find "$CLI/src" "$REPO"/packages/*/src -type f -newer "$CLI/dist/main.js" 2>/dev/null | head -1)"
# --fix builds the CLI and what it bundles; --pull builds every package (the MCP server's apps/mcp/dist too).
build="corepack pnpm turbo run build$([ $PULL = 1 ] || echo ' --filter=werkmeister')"
if [ ! -f "$CLI/dist/main.js" ] || [ -n "$newer" ] || [ $moved = 1 ]; then
  bad "dist is stale (${newer:-$([ $moved = 1 ] && echo "main moved" || echo "dist/main.js missing")})"
  if [ $FIX = 1 ]; then
    # A pull can add deps, and the CLI bundles core's dist: install, then let turbo build core first (SW-319).
    # FIX only after success: a restart, which follows a fix, can't help a failed build.
    if out="$(cd "$REPO" && corepack pnpm install --frozen-lockfile 2>&1 && $build 2>&1)"; then
      echo "FIX   corepack pnpm install --frozen-lockfile && $build"
    else
      build_failed=1
      echo "ERROR rebuild failed: $(grep -m3 -iE 'error' <<<"$out" | tr '\n' ' ')"
    fi
  fi
else ok "dist is up to date"; fi

# 3. WERKMEISTER_ROOT in env.sh points at the repo
envroot="$(sed -n 's/^export WERKMEISTER_ROOT=//p' "$HOME/.werkmeister/env.sh" 2>/dev/null)"
if [ "$envroot" = "$CLI" ]; then ok "env.sh WERKMEISTER_ROOT=$envroot"
else bad "env.sh WERKMEISTER_ROOT=${envroot:-<unset>} (want $CLI; fix werkmeister_root in ~/.werkmeister/config.yaml, then run werkmeister machine config --write)"; fi

# 4. Plugin loads from the repo folder, with no marketplace copy shadowing it
dirs="$(node -e 'try{console.log(require(process.argv[1]).env?.CLAUDE_CODE_PLUGIN_DIRS??"")}catch{}' "$SETTINGS")"
if [[ ":$dirs:" == *":$PLUGIN:"* ]]; then ok "CLAUDE_CODE_PLUGIN_DIRS includes $PLUGIN"
else
  bad "CLAUDE_CODE_PLUGIN_DIRS=${dirs:-<unset>} (want it to include $PLUGIN)"
  if [ $FIX = 1 ]; then
    echo "FIX   add $PLUGIN to CLAUDE_CODE_PLUGIN_DIRS in $SETTINGS"
    node -e '
      const fs=require("fs"),[f,p]=process.argv.slice(1);
      const s=fs.existsSync(f)?JSON.parse(fs.readFileSync(f,"utf8")):{};
      s.env??={}; const d=(s.env.CLAUDE_CODE_PLUGIN_DIRS||"").split(":").filter(Boolean);
      s.env.CLAUDE_CODE_PLUGIN_DIRS=[...d,p].join(":"); s.env.CLAUDE_CODE_PLUGIN_DIR_WATCH="1";
      fs.writeFileSync(f,JSON.stringify(s,null,2)+"\n");' "$SETTINGS" "$PLUGIN"
  fi
fi
# 4b. The env this session actually started with; a launcher can override settings.json
live="${CLAUDE_CODE_PLUGIN_DIRS:-}"
if [ -n "$live" ]; then
  IFS=: read -ra live_dirs <<<"$live"
  for d in "${live_dirs[@]}"; do
    [ -z "$d" ] || [ -d "$d" ] || bad "live CLAUDE_CODE_PLUGIN_DIRS has a missing dir: $d (restart Claude so it picks up $SETTINGS)"
  done
  if [[ ":$live:" == *":$PLUGIN:"* ]]; then ok "live CLAUDE_CODE_PLUGIN_DIRS includes $PLUGIN"
  else bad "live CLAUDE_CODE_PLUGIN_DIRS=$live (want it to include $PLUGIN; restart Claude)"; fi
fi
if grep -q '"werkmeister@' "$HOME/.claude/plugins/installed_plugins.json" 2>/dev/null; then
  bad "a marketplace werkmeister plugin is installed and shadows the repo folder (run: claude plugin uninstall werkmeister)"
else ok "no marketplace werkmeister plugin installed"; fi

# 5. Plugin MCP server is launched through the PATH binary checked above
cmd="$(node -e 'console.log(require(process.argv[1]).mcpServers.werkmeister.command)' "$PLUGIN/.mcp.json" 2>/dev/null)"
[ "$cmd" = werkmeister ] && ok "plugin MCP runs '$cmd mcp' from PATH" || bad "plugin MCP command is '$cmd' (expected werkmeister)"

# 6. VS Code extension is not older than its source, or that of the packages its esbuild.mjs bundles
# in. VS Code Remote installs to ~/.vscode-server (SW-1720). --fix only reports; --pull, the
# person's own rebuild, reinstalls it.
ext_dirs=("$HOME/.vscode/extensions" "$HOME/.vscode-server/extensions")
ext_install="corepack pnpm --filter werkmeister-vscode install:local"
# By hand, core's dist may be old too: build first, but never the CLI or MCP server a wave is running on.
ext_run="cd $REPO && corepack pnpm turbo run build --filter=werkmeister-vscode && $ext_install"
# Sets ext, the newest install in $1, and newer, a source file changed since.
ext_state() {
  ext="$(ls -td "$1"/jbbz.werkmeister-vscode-* 2>/dev/null | head -1)"; newer=""
  [ -z "$ext" ] || newer="$(find "$REPO"/packages/werkmeister-{vscode,core,ui}/src -type f -newer "$ext" 2>/dev/null | head -1)"
}
ext_found=0; stale=()
for d in "${ext_dirs[@]}"; do
  ext_state "$d"
  [ -n "$ext" ] || continue
  ext_found=1
  if [ -n "$newer" ]; then
    stale+=("$d")
    bad "VS Code extension ${ext##*/} in $d is older than $newer (run: $ext_run)"
  else ok "VS Code extension ${ext##*/} in $d is up to date"; fi
done
[ $ext_found = 1 ] || ok "no VS Code extension installed, so none checked (looked in ${ext_dirs[0]} and ${ext_dirs[1]})"
if [ $PULL = 1 ] && [ ${#stale[@]} -gt 0 ]; then
  # An install now would bundle the old packages and still look new to the next check.
  if [ "${build_failed:-0}" = 1 ]; then echo "ERROR VS Code extension not reinstalled: the rebuild failed"
  # Outside a VS Code terminal, VS Code Remote's `code` only prints that it can't run, and exits 0.
  elif ! [[ "$(code --version 2>/dev/null)" =~ ^[0-9] ]]; then
    echo "ERROR VS Code extension not reinstalled: \`code\` isn't usable from this shell; in VS Code's own terminal, run: $ext_run"
  elif out="$(cd "$REPO" && $ext_install 2>&1)"; then
    for d in "${stale[@]}"; do
      ext_state "$d"
      if [ -z "$newer" ]; then echo "FIX   $ext_install, into $d (reload the VS Code window to load it)"
      else echo "ERROR VS Code extension in $d is still old: \`code\` here installs elsewhere; in the terminal of the VS Code that uses it, run: $ext_run"; fi
    done
  else echo "ERROR VS Code extension install failed: $(grep -m3 -iE 'error' <<<"$out" | tr '\n' ' ')(in VS Code's own terminal, run: $ext_run)"; fi
fi

# 7. --pull: regenerate the registry from the repos' fragments, then restart the daemon on the new build.
if [ $PULL = 1 ]; then
  if out="$("$CLI/werkmeister" registry sync 2>&1)"; then
    ok "registry synced"
    # SW-1261: the wave starts here; `issue start` accepts this commit while the wave runs (SW-1293).
    wave="$(git -C "$REPO" rev-parse HEAD)"
    home="$(dirname "${WERKMEISTER_CONFIG_FILE:-$HOME/.werkmeister/config.yaml}")" # where the CLI reads it: sandboxHome()
    home="${home/#\~/$HOME}" # configPath() expands a leading ~
    mkdir -p "$home" && printf '{"commit":"%s","at":"%s"}\n' "$wave" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$home/wave.json" &&
      ok "wave start recorded: $wave ($home/wave.json)"
  else echo "ERROR werkmeister registry sync failed: $(tail -3 <<<"$out" | tr '\n' ' ')"; drift=1; fi
  if out="$("$CLI/werkmeister" daemon restart 2>&1)"; then ok "daemon restarted"
  else echo "ERROR werkmeister daemon restart failed: $(tail -3 <<<"$out" | tr '\n' ' ')"; drift=1; fi
fi

[ $drift = 0 ] && echo "RESULT clean" || echo "RESULT drift found$([ $FIX = 1 ] && echo ', fixes applied: rerun to confirm')"
exit $drift
