# Writing docs

How to write a page for werkmeister.io or anywhere under `docs/`. The pages are the first thing a new user reads, so write for someone who has never seen werkmeister.

## Voice

- **Short sentences, plain words.** One idea per sentence. If a sentence needs a second comma-joined clause, split it.
- **Say what the reader gets first.** Open a page or section with what it lets them do. How it works comes after.
- **Define a term the first time it appears, or drop it.** A reader can't look up an internal name. Link the page that explains it, or say it in plain words.
- **Name the command, not the idea.** "Run `werkmeister feature up`" beats "bring the environment up".
- **Keep facts checkable.** Every command, flag, path and tool you name must exist. `pnpm run docs:check` fails when one doesn't (see [docs-sync.md](docs-sync.md)).

## What to leave out

These read as machine-written. Cut them:

- Contrast framing: "it's not X, it's Y", "not only … but also".
- Staged openers: "Here's the thing:", "Let's dive in", "In this guide we will …".
- Lists of three for rhythm, when there are really two items, or four.
- Several dashes in one sentence. Use a full stop or brackets.
- Big claims: "seamless", "robust", "powerful", "game-changer". Say what it does and let the reader judge.
- Closing one-liners that restate the paragraph.

## Steps a skill can run

If a section walks the reader through more than two or three steps that a werkmeister skill already runs (setup, diagnose, routing-test, workspace-pr, postmortem …), say "run `/werkmeister:<skill>`" and one line on what it does. Keep the manual steps only as a fallback for readers without the plugin.

## Approving a page

Every page on werkmeister.io but the home page shows an "Under construction" sign until it is approved. To approve a page, add `approved: true` to its frontmatter, in the same PR as the text fix. Set it only once a person has reviewed the page's text. Leave it out, or set `approved: false`, to keep the sign.

## What the check catches

`pnpm run docs:check` flags a stock phrase in the prose of a published page (the `BANNED_PHRASES` list in [`scripts/check-docs.mjs`](../scripts/check-docs.mjs)). Code spans, fences and links are skipped. A published line that has to quote one carries `<!-- docs-check: ignore -->`. It also flags a sentence of more than 40 words, counted per line, where a code span or a link is one word. Table rows are skipped. Forty is the ceiling, not the aim. A person reads every changed page before it merges.
