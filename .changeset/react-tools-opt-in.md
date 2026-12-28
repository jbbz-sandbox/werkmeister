---
"werkmeister": minor
"werkmeister-core": minor
---

A repo can let agents inspect its running React app. List the new built-in MCP server `chrome-devtools-react` in an archetype of the repo's own, and load `react-devtools-cdt-mcp` in the app in development only. It drives a temporary window of the browser set in `overrides.browser`. No built-in archetype turns it on, so existing workspaces don't change. Steps: `docs/registry-fragments.md`, "React DevTools for agents".
