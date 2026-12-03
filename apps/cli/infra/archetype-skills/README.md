# Archetype skills

Skill bundles an archetype names in its `skills:` list (SW-1428). `werkmeister workspace init` copies each bundle the workspace's archetypes list into its skills folder (`.claude/skills/<name>/` for Claude Code), with an empty `.werkmeister-archetype-skill` marker file in it. It replaces or removes only folders that carry that marker, so edits to a projected copy are lost at the next init, while a same-named skill the person installed themselves is left alone (with a warning when the archetype wants that name). Other skill folders are not touched. Like `.mcp.json`, the bundles refresh only when init runs again.

Each folder is a third-party skill, copied at a pinned commit. To refresh one, copy the upstream folder at a new commit, reapply the edits listed below, update the commit here, and run the repo's lint row.

| Bundle | Upstream | Commit | License | Local edits |
|---|---|---|---|---|
| `vercel-react-best-practices` | [vercel-labs/agent-skills](https://github.com/vercel-labs/agent-skills) `skills/react-best-practices` | `5a37a6329fbad3666c3207392a6a7c0110e92efb` | MIT (its `SKILL.md` frontmatter; the upstream repo has no LICENSE file) | `AGENTS.md`: three links to `./<rule>.md` point to `./rules/<rule>.md` (`async-defer-await`, `async-cheap-condition-before-await`, `server-hoist-static-io`). Added `LICENSE` with the MIT text for Vercel, since upstream ships none |
