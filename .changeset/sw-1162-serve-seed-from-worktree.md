---
"werkmeister": patch
---

SW-1162: `werkmeister workspace serve --dashboard` seeds its temp HOME with the worktree's own built seed (`apps/cli/dist/dashboard-seed.js`), run in a throwaway container with no network, instead of the installed CLI's. A seed change on a branch now shows in that branch's dashboard check.
