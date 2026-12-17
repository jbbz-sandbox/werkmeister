#!/bin/bash
# Merge a PR through the repo's merge queue: wait for its checks, enqueue it,
# wait for the merge. Auto-merge is off on the werkmeister repo, so
# `gh pr merge` (plain or --auto) fails there; the queue takes the GraphQL enqueue.
# The werkmeister version PR queues itself (.github/workflows/queue-version-pr.yml).
# Usage: queue-pr.sh <pr> [owner/repo]
# Exit 0 merged; 1 checks failed, the PR moved, a review thread is unresolved, it left the queue unmerged, or a wait timed out.
set -uo pipefail

PR="${1:?usage: queue-pr.sh <pr> [owner/repo]}"
R="${2:-$(gh repo view --json nameWithOwner -q .nameWithOwner)}"
EVERY="${QUEUE_PR_INTERVAL:-30}"
TRIES="${QUEUE_PR_TRIES:-90}"

head_of() { gh pr view "$PR" -R "$R" --json headRefOid -q .headRefOid; }
queue_state() {
  gh api graphql -F n="$PR" -f o="${R%/*}" -f r="${R#*/}" \
    -f query='query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){state isInMergeQueue}}}' \
    -q '.data.repository.pullRequest | "\(.state) \(.isInMergeQueue)"'
}

# A branch just pushed by a bot (the Changesets version PR) lists no checks for a while: not a failure.
for _ in $(seq 1 "$TRIES"); do
  gh pr checks "$PR" -R "$R" 2>&1 | grep -q "no checks reported" || break
  sleep "$EVERY"
done
head="$(head_of)"
if ! gh pr checks "$PR" -R "$R" --watch --interval "$EVERY" >/dev/null 2>&1; then
  echo "ERROR #$PR checks failed:"
  gh pr checks "$PR" -R "$R" 2>&1 | grep -v pass
  exit 1
fi
# A push during the wait (a version PR re-versioned by a merge to main) means the checks were another commit's.
[ "$(head_of)" = "$head" ] || { echo "ERROR #$PR moved during its checks; run again"; exit 1; }

# SW-1458: main's ruleset requires every review thread resolved, outdated ones too; name them, resolve none.
# shellcheck disable=SC2016 # $o, $r, $n are GraphQL variables, not shell
threads="$(gh api graphql -F n="$PR" -f o="${R%/*}" -f r="${R#*/}" \
  -f query='query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){reviewThreads(first:100){nodes{isResolved comments(first:1){nodes{url}}}}}}}' \
  -q '[.data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved | not) | .comments.nodes[0].url] | "\(length) \(join(", "))"')" \
  || { echo "ERROR #$PR review threads unread"; exit 1; }
n="${threads%% *}"
[ "$n" = 0 ] || {
  echo "ERROR #$PR $n unresolved review threads: ${threads#* }; main requires every thread resolved. Run werkmeister pr thread on each, then run again"
  exit 1
}

id="$(gh pr view "$PR" -R "$R" --json id -q .id)"
if out="$(gh api graphql -f id="$id" \
  -f query='mutation($id:ID!){enqueuePullRequest(input:{pullRequestId:$id}){mergeQueueEntry{position}}}' 2>&1)"; then
  echo "QUEUED #$PR"
elif [[ "$out" == *"already in the queue"* ]]; then
  # Queued by something else (pr watch, a person in the UI): wait for that entry (SW-1214).
  pos="$(gh api graphql -F n="$PR" -f o="${R%/*}" -f r="${R#*/}" \
    -f query='query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){mergeQueueEntry{position}}}}' \
    -q '.data.repository.pullRequest.mergeQueueEntry.position // "?"' 2>/dev/null)"
  echo "#$PR already queued (position ${pos:-?})"
else
  echo "$out" >&2
  echo "ERROR #$PR could not be queued"
  exit 1
fi

for _ in $(seq 1 "$TRIES"); do
  sleep "$EVERY"
  case "$(queue_state)" in
    MERGED*) echo "MERGED #$PR"; exit 0 ;;
    # Out of the queue and still open: its merge_group run failed, or a push (force-push included) removed it.
    "OPEN false") echo "ERROR #$PR left the queue unmerged; see: gh run list -R $R -e merge_group -L 1"; exit 1 ;;
  esac
done
echo "ERROR #$PR still not merged after $((TRIES * EVERY))s"
exit 1
