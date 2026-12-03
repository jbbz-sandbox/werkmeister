---
"werkmeister": minor
---

A `react-19` archetype for React 19 web services: `node-web`'s standards plus a `react-19` module (`ui, config, testing, react-19`), `context7`, and the `vercel-react-best-practices` skill. `werkmeister machine detect` picks it when a web package's `react` range starts at 19 or above. An archetype can now list `skills:`, bundles from `apps/cli/infra/archetype-skills/` that `workspace init` copies into the workspace's skills folder. The registry check (`standards check`) needs a `react-19` module in your standards tree once you upgrade, even if no service uses the archetype yet (SW-1428).
