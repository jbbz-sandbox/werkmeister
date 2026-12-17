# Entry skills

The skills `werkmeister workspace init` copies into every jit workspace's skills folder (`.claude/skills/<name>/` for Claude Code); `werkmeister skills check|sync` refreshes them and prunes stale `w9r-` folders. An icm workspace gets only `w9r-ponytail` and `w9r-ponytail-review`, the two its stage contracts invoke; its `skills check|sync` refreshes those and prunes nothing. Each folder's `SKILL.md` is copied, plus its `LICENSE` when it has one.

Most are written here. Two are third-party, copied at a pinned commit. To refresh one, copy the upstream file at a new commit, reapply the edits listed below (keeping the notice comment after the frontmatter), and update the commit here and in that comment.

| Skill | Upstream | Commit | License | Local edits |
|---|---|---|---|---|
| `w9r-ponytail` | [DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail) `skills/ponytail/SKILL.md` | `96608e078b2d5ea607c5c3b8b5a54d1c1fba6846` (v5.3.3) | MIT (`LICENSE` beside it) | Frontmatter `name: w9r-ponytail`. `/ponytail lite\|full\|ultra` reads `/w9r-ponytail`. An HTML comment after the frontmatter carries the upstream, commit and MIT notice |
| `w9r-ponytail-review` | [DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail) `skills/ponytail-review/SKILL.md` | `96608e078b2d5ea607c5c3b8b5a54d1c1fba6846` (v5.3.3) | MIT (`LICENSE` beside it) | Frontmatter `name: w9r-ponytail-review`. `/ponytail-review` in the description reads `/w9r-ponytail-review`. The description drops "review this", "code review", "review the last commit" and "review my PR" and says it is the quality pass `w9r-review` runs: those phrases go to `w9r-review`, which loads the standards and decision notes first (SW-1449). The same notice comment |
