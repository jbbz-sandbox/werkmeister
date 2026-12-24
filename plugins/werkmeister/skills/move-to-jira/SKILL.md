---
name: move-to-jira
description: Use when GitHub issues should be moved, migrated, copied or consolidated into Jira, when asked whether a repo's GitHub issues "have been moved", or when retiring GitHub Issues in favour of a Jira project.
---

# move-to-jira

`move.py` (next to this file) does the move. It carries over each issue's title, Markdown body (converted to Jira's ADF format, including tables), type, labels, parent/sub-issue structure and "blocked by" dependencies. It then closes the GitHub issue with a link to its new home. You decide **what** moves and get the person's OK. The script does the rest.

`werkmeister issue create` files one issue at a time; use it for a single new ticket, this skill for a batch from GitHub.

## Steps

1. **Find what's left.** List the open GitHub issues (`gh issue list -R OWNER/NAME --state open`). Search the Jira project for each one's topic, not only its title, for example `project = KEY AND text ~ "dockerode"`. Any that Jira already covers go in `--existing N=KEY`, so they're closed on GitHub and nothing new is created. Ask which issues to move if the person hasn't said.
2. **Dry run.** `KEY` is the Jira key of a project in `werkmeister project list`. Load its credentials in the same shell, then show the person the plan the script prints:
   ```bash
   eval "$(werkmeister project env <project name>)"
   python3 -I "<this skill's dir>/move.py" --repo OWNER/NAME --project KEY --all-open [--existing N=KEY ...] --dry-run
   ```
   `project env` prints the token: run it only inside `eval "$(…)"`, never bare. The script reads only `JIRA_BASE_URL`, `JIRA_EMAIL` and `JIRA_API_TOKEN`, and exits with that hint when one is missing. A site with no token yet: `werkmeister project add <project name>` stores one.
   The script skips closed issues and says why: either already moved (it finds the "Moved to Jira: KEY" comment) or closed as fixed or not planned. A closed issue that was fixed normally needs no Jira issue. Tell the person instead of creating one.
   Use `--issues N ...` instead of `--all-open` to move a subset. Before any write, confirm the scope, and that **closing the GitHub issues notifies their watchers**.
3. **Move.** Rerun without `--dry-run` and add `--close`. If it stops on an error, fix the cause and rerun. Issues already created are skipped, because the GitHub→Jira map is saved after every create in `~/.cache/issue-moves/`.
4. **Verify** by re-reading the new issues from Jira (type, parent, priority, links). Check that `gh issue list --state open` no longer shows them, and give the person the new keys.

## What the script decides

| GitHub | Jira |
|---|---|
| Issue with sub-issues in the set | Epic. Its sub-issues become its children. |
| Label `bug` / `enhancement`, `feature` / `task` | Bug / Story / Task. Any other label is copied as a Jira label. |
| "Blocked by" relationship, or a `**Depends on**` list of `#N` in the body | A Jira "blocks" link |
| `#N` reference to a moved issue | Rewritten to its Jira key |
| Closing | A comment "Moved to Jira: KEY" on the GitHub issue, then closed as *not planned* |

New issues go to the backlog at `--priority` (default Medium). Ranking them is a separate step: the `werkmeister:triage` skill.

## Common mistakes

- **Moving without `--existing` for issues Jira already covers.** That creates duplicates. Check by topic first (step 1).
- **Dependency on an issue that isn't moving.** The dry run flags it with `!`. Add `--existing N=KEY` or accept that the link is skipped.
- **`INVALID_INPUT` on a description** means Jira rejected the ADF. `md2adf/conv.mjs` already handles the known case, a table inside a list item. For any other case, send the description's top-level blocks one at a time to find the bad one, fix `conv.mjs` in this skill's folder (each run copies it to `~/.cache/werkmeister/md2adf/`, where `marklassian` is installed), then rerun.
- **Jira → GitHub** isn't scripted. This skill only moves issues one way.
