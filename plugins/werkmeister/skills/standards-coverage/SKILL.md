---
name: standards-coverage
description: Use when asked which code a standard should cover but no applies_to glob matches - "standards coverage", "find applies_to misses", "which files does the service standard miss", "check glob coverage", or "/standards-coverage". Needs the Graphify MCP. Writes a report and changes nothing.
---

# standards-coverage

A standard loads only when an edited path matches its `applies_to` globs. Code that does a standard's job at an unexpected path never gets that standard. This skill asks Graphify where each standard's kind of code lives, drops the files a glob already covers, reads the rest, and reports the misses. **It writes nothing but its report: no standard, glob or code edits.** Fixes are suggestions in the report.

Run it from the repo's checkout (`<checkout>`).

## Steps

0. **Graphify.** Call `list_repositories`. If no Graphify MCP tool is available, the call errors, or the repo (step 1) is not listed or not `queryable`, say "standards-coverage needs the Graphify MCP connected and <owner/name> indexed; it is not, so no report was written." and stop. Nothing else runs and no file is written.
1. **Repo and graph age.** `repository_id` = the `owner/name` from `git -C <checkout> remote get-url origin`. Record `git -C <checkout> rev-parse HEAD`. Every Graphify answer carries `commitSha`; when it differs from HEAD, the report's header says `graph as of <commitSha>, HEAD at <sha>; only main is indexed`.
2. **Standards.** Run `werkmeister standards match --repo <checkout>` with no files. Its `standards` list is the work list; universal standards are already left out. Never read the standards config yourself: the command resolves the configured tree (`--tree <dir>` names another). For each standard, read the file at its `path` (its rule headings and bold rule leads) and the file names and titles under `references_dir`.
3. **Ask Graphify**, every standard's call in one message: `query_graph` with `skeleton: true`, `k: 30`, `repository_id`, and a prose question: `Where is code that <summary>? It typically <two or three rule leads>; names like <task_signatures>.` `task_signatures` only add wording: they never count as coverage. The candidates are the answer's `source_files`, without `.json`, `.md`, `.yaml` and `.yml` files, except the extensions that standard's own `applies_to` globs name (a `config` miss can be a compose file).
4. **Drop covered files.** Run `werkmeister standards match --repo <checkout> <every candidate file>` once. Drop each (standard, file) pair whose `files[<file>]` lists that standard. Its matcher is the edit gate's (`*` and `**` cross `/`), so never judge a glob by eye.
5. **Read each remaining file.** This step is required: Graphify also returns unrelated files. Read the file and decide whether it really is that standard's kind of code, judged against the standard's rules. For a miss, record the evidence (the symbol and `file:line` that does the standard's job) and its imports: `graphify_imports_exports`, plus the file's own `import` lines, since external packages such as `express` are not graph edges. Anything else is a false positive, with a one-line reason. When the graph's `commitSha` differs from HEAD, read the file as of HEAD and note any symbol that moved.
6. **Write the report.** The default path is `~/.werkmeister/standards-coverage/<repo>-<YYYY-MM-DD>.md`, or the path the person gives. Then print a per-standard summary (misses / false positives) in chat with the report's path.

## Report

```
# Standards coverage: <owner/name>, <date>
Tree: <tree> (+ <repo_tree>) · graph <commitSha> · HEAD <sha> [graph as of <commitSha>, HEAD at <sha>; only main is indexed]

## Summary
| Standard | Candidates | Already covered | Misses | False positives |

## <domain>
### Misses
| File | Evidence (symbol, line) | Imports |
### False positives (<n>)
| File | Why not |
### Shared signals
- Path patterns common to the misses → candidate glob
- Imports common to the misses → candidate import signal
```

Every standard gets its section, with its false-positive count, even when it has no misses ("none"). The false-positive counts show how far Graphify's answers can be trusted without reading each file.

## Limits

- Only `main` is indexed, and answers describe the code at `commitSha`.
- `k: 30` caps the candidates per standard, so a miss can sit past the cap.
- On a Free-plan graph, docs other than the README are not indexed.
- Coverage is `applies_to` only. A standard that loads through `task_signatures` matched task text, not a file.
