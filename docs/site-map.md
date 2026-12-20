# Site map

How werkmeister.io is organised, for contributors. The site serves the repo's docs in place, so a page's URL is its repo path. `GROUPS` in `apps/docs-site/.vitepress/config.mjs` is the nav and the page list; this file records it. A page added to `GROUPS` must also be linked from its section's index page: `apps/docs-site/orphans.test.mjs` follows only links in page content, from the home page.

## Sections

- **Get started**
  - [Overview](overview.md) (section index)
  - [Why Werkmeister](why.md)
  - [Quick start](quick-start.md)
  - [Concepts](pillars/index.md): the seven pillars
- **Use it**
  - [Tasks](tasks/index.md) (section index)
  - [Create a workspace](tasks/create-workspace.md), [Run a workspace](tasks/run-workspace.md), [Close out](tasks/close-out.md): steps in surface tabs
  - [Run several at once](tasks/several-at-once.md), [Browser tests](tasks/browser-tests.md), [Debug a service](tasks/debug-a-service.md)
  - [Workspace lifecycle](workspace-lifecycle.md), [Guardrails](guardrails.md), [ICM workflows and stages](icm-workflows.md), [Teams](teams.md), [Logging](logging.md)
- **Control surfaces**
  - [Overview](surfaces/index.md) (which surface does what)
  - [CLI](surfaces/cli.md), [Dashboard](surfaces/dashboard.md), [VS Code extension](surfaces/vscode.md), [Claude Code](surfaces/claude-code.md), [MCP and Claude Desktop](surfaces/mcp.md), [SDK](surfaces/sdk.md)
- **Configure**
  - [Configure](configure/index.md) (section index)
  - [Configuration](configuration.md), [Add a repo and a project](onboarding.md), [Setting up a repo](repo-setup.md), [Registry fragments](registry-fragments.md), [Issue trackers](issue-trackers.md), [GitHub push events](github-ingest.md)
- **Extend**
  - [Extensibility](extend/index.md) (section index, and the Extensibility pillar)
  - [Harnesses](harnesses.md), [Container manager](extend/container-manager.md), [Browser](extend/browser.md)
- **Reference**
  - [Reference](reference/index.md) (section index)
  - [CLI reference](cli-reference.md), [Topology](topology.md), [Architecture](werkmeister-architecture.md), [Troubleshooting](troubleshooting-advanced.md), [Known issues](known-issues.md), [Third-party software](third-party.md)

Off the nav, linked from page content: [Docker resources](docker-resource-optimization.md) (from the resource pillar) and the [Claude Code plugin](../plugins/werkmeister/README.md) (from the Claude Code surface and the Extend index).

Footer (home page): Contributing (`docs/contributing.md` on GitHub) and Third-party software.

## Pillars

| Pillar | Page |
|---|---|
| Human-in-the-loop gates | [pillars/gates.md](pillars/gates.md) (placeholder) |
| Agent workflows | [pillars/workflows.md](pillars/workflows.md) |
| The right setup for every task | [pillars/setup.md](pillars/setup.md) |
| SDLC management | [pillars/sdlc.md](pillars/sdlc.md) (placeholder) |
| Metrics and self-improvement loops | [pillars/metrics.md](pillars/metrics.md) (placeholder) |
| Resource and container management | [concepts.md](concepts.md) |
| Extensibility | [extend/index.md](extend/index.md) |

## Redirects

GitHub Pages has no server-side redirects, so each removed page gets a stub (`apps/docs-site/redirects.mjs`, written by the build's `buildEnd`).

| Old URL | New URL |
|---|---|
| `/docs/uis` | `/docs/surfaces/`; each old section anchor goes to its surface page (`#vs-code-extension` → `/docs/surfaces/vscode`) |
| `/docs/users-guide` | `/docs/tasks/` |
| `/docs/contributing` | `docs/contributing.md` on GitHub |
| `/docs/coverage` | `docs/coverage.md` on GitHub |
