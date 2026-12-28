---
name: docs-screenshots
description: Retake the screenshots in the werkmeister docs from demo data - the dashboard, its New workspace form and the Claude Code pane - and check each image's width and file size. Contributor-only. Use on "retake the docs screenshots", "refresh the dashboard image", "the pane looks different now, update the docs image", or "/docs-screenshots", and in any PR that changes what the dashboard or the pane draws.
---

# Retake the docs screenshots

One script seeds three demo workspaces, photographs them, checks the images and replaces the ones in `docs/images/uis/`. Run it from the repo root.

## 1. Check the machine

- It runs on the host, not in a container: the workspace containers have no Chrome.
- `node` and the `claude` CLI are on PATH. The pane render needs `claude`, but no login.
- Chrome comes from `CHROME`, else Playwright's `chrome-headless-shell`. Don't install a browser without asking the person.
- `apps/cli/dist/dashboard.js` is built from this branch: `pnpm turbo run build --filter=werkmeister`, in the feature's container when you are in a workspace.

## 2. Run it

```bash
node .claude/skills/docs-screenshots/retake.mjs
```

It takes about a minute, and prints each image's width, height and size. It exits 1 and replaces nothing when an image isn't 1280px wide or is 400 KB or more.

| It says | Do |
|---|---|
| `EEXIST … /tmp/features` | The dashboard's header shows that path, so the demo uses it. Look at what is in the folder, and ask before removing it |
| `No usable sandbox!` | Ubuntu's AppArmor blocks Chrome's sandbox. Point `CHROME` at a two-line wrapper outside the repo that runs the same Chrome with `--no-sandbox "$@"`. That is safe here: it opens only the demo page | <!-- name-check: ignore -->
| `not under 400000` | The page draws more than it did. Lower that page's `height` in `retake.mjs` |
| `the dashboard shows an error` | Fix what it names. The error, often with a real path in it, would be in the picture |
| `dockerode is not installed` | Run `pnpm install` in the main clone, never in a feature worktree on the host |
| `blank, or an error page` | The dashboard drew nothing. Rebuild it and run again |

## 3. Look at the images

Open all three. Check that:

- the cards are `demo-12`, `demo-15` and `demo-19`, showing Working, Needs you and Done
- no real workspace, path, account or cluster name shows
- the theme is light, and nothing is still loading
- the buttons read `＋ New workspace`, not a box in place of the plus. A box means the machine has no font with a full-width plus. macOS has one; on Linux, `fc-list ':charset=ff0b'` names one or prints nothing

Commit the images that changed, with the change that made them different.

## Not covered

- `mcp-list.png`, `mcp-form.png` and `vscode-tree.png` come from Claude Desktop and VS Code, so a person takes them. The same rules hold: demo data only, 1280px wide, under 400 KB.
- The home page hero is a drawing, not a screenshot: `apps/docs-site/.vitepress/theme/CraneHero.vue`.
- To bring a hand-taken image to 1280px, draw it in an `<img>` in headless Chrome. `sips` makes the file larger.
