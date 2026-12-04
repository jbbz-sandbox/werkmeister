# Entry skills

The skills `werkmeister workspace init` copies into every workspace's skills folder (`.claude/skills/<name>/` for Claude Code); `werkmeister skills check|sync` refreshes them and prunes stale `w9r-` folders. Only each folder's `SKILL.md` is copied.

Most are written here. Two are third-party, copied at a pinned commit. To refresh one, copy the upstream file at a new commit, reapply the edits listed below (keeping the notice comment after the frontmatter), and update the commit here and in that comment.

| Skill | Upstream | Commit | License | Local edits |
|---|---|---|---|---|
| `w9r-ponytail` | [DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail) `skills/ponytail/SKILL.md` | `96608e078b2d5ea607c5c3b8b5a54d1c1fba6846` (v5.3.3) | MIT (`LICENSE` beside it) | Frontmatter `name: w9r-ponytail`. `/ponytail lite\|full\|ultra` reads `/w9r-ponytail`. An HTML comment after the frontmatter carries the upstream, commit and MIT notice, since only `SKILL.md` reaches a workspace |
| `w9r-ponytail-review` | [DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail) `skills/ponytail-review/SKILL.md` | `96608e078b2d5ea607c5c3b8b5a54d1c1fba6846` (v5.3.3) | MIT (`LICENSE` beside it) | Frontmatter `name: w9r-ponytail-review`. `/ponytail-review` in the description reads `/w9r-ponytail-review`. The same notice comment |
