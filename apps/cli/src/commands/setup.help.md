## Description

The guided first run (and re-run) of a werkmeister machine. It asks everything up front, then walks through each prerequisite that lives outside the checkout: paths, browser, ingress, the service registry, the issue tracker, and optional tools (telepresence, the superpowers plugin, editor settings). It writes the machine-global config in `~/.werkmeister` and converges the rest.

It also writes the workspaces root's `CLAUDE.md`: a generated block between `<!-- >>> werkmeister root >>> -->` markers, refreshed on every run, with your own text below the end marker left alone. A hand-written `CLAUDE.md` with no block changes only if you say yes when setup asks (`--yes` and `--check` never change it). A hand copy in the root's `.claude/skills` of a skill the werkmeister plugin ships is reported, never removed.

## Examples

```bash
werkmeister machine setup           # guided
werkmeister machine setup --check   # report state, change nothing
werkmeister machine setup --yes     # accept every default
```
