---
"werkmeister-core": patch
"werkmeister": patch
---

New `werkmeister issue search <terms...>` lists a project's open issues matching the words (Jira `text ~`, GitHub issue search). The post-mortem skill runs it before filing, and comments on a matching open ticket or files with `--relates` to it, instead of filing a parallel ticket. When `pr status` moves an issue to Done, it searches its title. An open ticket that names the full path of a file the PR changed gets a comment saying part of it may have shipped. One naming only a file's basename, or matching only the words, is printed. A later `pr status` comments nothing again (SW-1312).
