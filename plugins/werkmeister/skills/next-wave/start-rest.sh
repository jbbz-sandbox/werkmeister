#!/bin/bash
# Start a wave's workspaces in rank order as the budget fits (SW-1220). next-wave step 5 starts every
# workspace through it (SW-1313): the first two with --no-fits, then the rest once, in the background.
# One workspace at a time, each only while fewer than the cap of these workspaces have a session running
# (those with every PR open or merged not counted) and `werkmeister budget fits --wait` has said yes (skipped with --no-fits).
# Usage: start-rest.sh [--cap N] [--no-fits] [<started dir>... --] <workspace dir>...
#   The cap is the machine's budget.sessions (4 when unset); --cap N replaces it for this run. 0 is no cap (SW-1485).
#   Dirs before `--` (the wave's starts so far) only count toward the cap; the rest start, in rank order.
set -uo pipefail

CAP=
OVERRIDE=
FITS=1
while :; do
  case "${1:-}" in
    --cap) CAP=$2 OVERRIDE=$2; shift 2 ;;
    --no-fits) FITS=; shift ;;
    *) break ;;
  esac
done
POLL=${NEXT_WAVE_POLL_S:-30}
CONFIRM=${NEXT_WAVE_CONFIRM_S:-5}
S=${NEXT_WAVE_SCRATCH:-${TMPDIR:-/tmp}/next-wave}
mkdir -p "$S"
ALL=("$@")
START=("$@")
for i in "${!ALL[@]}"; do
  [ "${ALL[$i]}" = -- ] && { START=("${ALL[@]:$((i + 1))}"); unset 'ALL[i]'; break; }
done

# Only macOS has `open -a Terminal`; anywhere else each session runs in tmux (SW-1580).
MUX=
if [ "$(uname)" != Darwin ]; then
  MUX=1
  command -v tmux >/dev/null || { echo "stopped: tmux is not installed; install it (e.g. sudo apt install tmux) and rerun"; exit 2; }
fi

# Any live session counts, with or without --remote-control (SW-1369): VS Code and Desktop sessions run without it.
live() { werkmeister internal session-live "$1" >/dev/null 2>&1; }
# Claude Code's hooks run only once its trust prompt is answered, so a bare process with no session record hasn't begun.
begun() { werkmeister internal session-live "$1" 2>/dev/null | grep -q '^session '; }
# tmux turns . and : in a session name into _. Quoted: zsh reads a bare =word as a command's path.
attach() { echo "tmux attach -t '=${1//[.:]/_}'"; }
# 0 is live, 3 is free; anything else (an older global werkmeister without the command) would read every
# workspace as free, so the cap and the no-relaunch rule would silently stop holding.
werkmeister internal session-live "$S" >/dev/null 2>&1
case $? in 0|3) ;; *) echo "stopped: \`werkmeister internal session-live\` is missing or failing; update the global werkmeister"; exit 2 ;; esac

# Sets RUNNING, the live sessions that use a slot, and OPEN and MERGED, those that don't: with its PRs open a session
# only waits for review (SW-1651), and a merged one stays open until the release, which waits for the queued ones too
# (SW-1623).
count() {
  local d s
  RUNNING=0 OPEN=0 MERGED=0
  for d in "${ALL[@]}"; do
    s=$(werkmeister internal session-live "$d" 2>/dev/null) || continue
    case $s in
      *$'\n'prs-open) OPEN=$((OPEN + 1)) ;;
      *$'\n'"wave-ended "*) MERGED=$((MERGED + 1)) ;;
      *) RUNNING=$((RUNNING + 1)) ;;
    esac
  done
}

# node, not jq: werkmeister always has node, and the plugin's tests run where jq isn't.
js() { node -e "const fs = require('fs'), [a, b] = process.argv.slice(1), j = () => JSON.parse(fs.readFileSync(a, 'utf8')); $1" "${@:2}"; }

if [ -z "$CAP" ]; then
  werkmeister budget status --json >"$S/budget.json" 2>/dev/null
  CAP=$(js "console.log(j().sessions.limit)" "$S/budget.json" 2>/dev/null) ||
    { CAP=4; echo "can't read budget.sessions from \`werkmeister budget status --json\`: using a cap of 4"; }
fi
# An older global werkmeister has no --sessions, and no session limit to override: the cap above still holds the wave.
# No grep -q: it can end the pipe early, which pipefail reads as "no such option".
[ -z "$OVERRIDE" ] || werkmeister budget fits --help 2>/dev/null | grep -e --sessions >/dev/null || OVERRIDE=

launch() {
  local D=$1 W L m
  W=$(basename "$D")
  werkmeister workspace prompt --args --start "$D" >"$S/$W.json" || return 1
  js "console.log([j().background, j().prompt].filter(Boolean).join('\n\n'))" "$S/$W.json" >"$S/$W.prompt"
  # The interactive decisions next-wave writes for each start (step 5).
  [ -f "$D/.werkmeister/next-wave-decisions.txt" ] &&
    printf '\n%s\n' "$(cat "$D/.werkmeister/next-wave-decisions.txt")" >>"$S/$W.prompt"
  case "${WERKMEISTER_LAUNCHER:-}" in vscode|terminal) L=$WERKMEISTER_LAUNCHER ;;
    *) [ "${CLAUDE_CODE_ENTRYPOINT:-}" = claude-vscode ] || [ "${TERM_PROGRAM:-}" = vscode ] && L=vscode || L=terminal ;; esac
  if [ -z "$MUX" ] && [ "$L" = vscode ]; then
    open "vscode://jbbz.werkmeister-vscode/claude?$(js "console.log('workspace=' + encodeURIComponent(b) + '&mode=new&remote_control=1&prompt=' + encodeURIComponent(fs.readFileSync(a, 'utf8')))" "$S/$W.prompt" "$W")"
  else
    m=$(js "console.log(j().model || '')" "$S/$W.json")
    printf '#!/bin/bash\ncd %q && exec claude "$(cat %q)" --remote-control %q%s\n' "$D" "$S/$W.prompt" "$W" "${m:+ --model $m}" >"$S/$W.command"
    chmod +x "$S/$W.command" || return 1
    [ -n "$MUX" ] || { open -a Terminal "$S/$W.command"; return; }
    # A tmux session gets the tmux server's environment, maybe another Claude session's: drop its CLAUDE* variables,
    # then read the login profile as Terminal does, this PATH first.
    tmux new-session -d -s "${W//[.:]/_}" bash -c \
      'for v in $(compgen -e CLAUDE); do [ "$v" = CLAUDE_CODE_PLUGIN_DIRS ] || unset "$v"; done; exec bash -lc "$1" "$@"' \
      start-rest 'PATH=$1:$PATH; exec "$2"' "$PATH" "$S/$W.command"
  fi
}

for D in "${START[@]}"; do
  W=$(basename "$D")
  said=
  live "$D" && { echo "skipped $W: it already has a live session"; continue; }
  while count; [ "$CAP" != 0 ] && [ "$RUNNING" -ge "$CAP" ]; do
    left=
    [ "$OPEN" = 0 ] || left="$OPEN with open PRs"
    [ "$MERGED" = 0 ] || left="${left:+$left and }$MERGED merged"
    left=${left:+, $left not counted}
    [ -n "$said" ] || { echo "waiting: $RUNNING wave sessions running (cap $CAP$left), next is $W"; said=1; }
    sleep "$POLL"
  done
  if [ -n "$FITS" ]; then
    werkmeister budget fits "$D" --wait ${OVERRIDE:+--sessions "$OVERRIDE"}
    case $? in
      0) ;;
      75) echo "skipped $W: budget fits stopped waiting"; continue ;;
      *) echo "skipped $W: it never fits the budget, or the budget can't be read"; continue ;;
    esac
  fi
  # A window that opened late during the waits above is a session already: never a second launch.
  live "$D" && { echo "skipped $W: it already has a live session"; continue; }
  launch "$D" || { echo "skipped $W: its start prompt could not be made, or its session could not be opened"; continue; }
  ok=
  for _ in $(seq 12); do
    begun "$D" && { ok=1; break; }
    sleep "$CONFIRM"
  done
  if [ -n "$ok" ]; then
    echo "started $W${MUX:+ · attach: $(attach "$W")}"
  elif live "$D"; then
    [ -n "$MUX" ] && how="Answer it: $(attach "$W")" || how="Answer it in the session's window"
    echo "needs a person $W: its session is open but hasn't begun, probably at Claude Code's trust prompt. $how"
  else
    echo "not confirmed $W: no session after 60 s"
  fi
done
