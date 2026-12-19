---
layout: home
hero:
  name: Werkmeister
  text: A foreman for coding agents
  tagline: "Autonomous where it can be, human where it must be. One agent per ticket, each in its own git worktree and containers. Bring your harness (Claude Code, OpenCode or Codex), any OCI container manager, and your tracker (Jira, GitHub Issues, or your own)."
  actions:
    - theme: brand
      text: Get started
      link: /docs/quick-start
    - theme: alt
      text: GitHub
      link: https://github.com/jbbz-sandbox/werkmeister
    - theme: alt
      text: SDK reference
      link: /sdk/
features:
  - title: Human-in-the-loop gates
    details: "Agents run on their own and stop where the call is a person's: what to build, whether it is right, when it ships.<br>“Should the facet panel collapse on phone widths?” waits for you."
    link: /docs/pillars/gates
  - title: Agent workflows
    details: A spike, a feature, a refactor each get their own stages.<br>A bug gets reproduce → fix → exercise → propose.
    link: /docs/pillars/workflows
  - title: The right setup for every task
    details: Each workspace is set up from its work type and its services' archetypes.<br>A docs change gets the docs checks; a service gets its own test and validate commands.
    link: /docs/pillars/setup
  - title: SDLC management
    details: "Each ticket goes from the tracker to a shipped PR, and its issue moves with it.<br>In Progress when the workspace opens, In Review with the PR, Done when it ships."
    link: /docs/pillars/sdlc
  - title: Metrics and self-improvement loops
    details: Each run's timings and errors are recorded, so you can see where the time went.<br>A post-mortem turns what went wrong into a change to the next run.
    link: /docs/pillars/metrics
  - title: Resource and container management
    details: Each ticket gets its own workspace, git worktree, containers and routing, side by side without collisions.<br><code>X-Feature=checkout-retry</code> on <code>frontend.local.werkmeister.io</code> reaches that workspace's containers.
    link: /docs/concepts
  - title: Extensibility
    details: Use the tools you already have.<br>Your tracker, your agent harness, your container manager, your browser and your test commands.
    link: /docs/extend/
---

## The docs

- [Get started](/docs/overview): what Werkmeister is, why it exists, a first workspace, and the concepts.
- [Use it](/docs/tasks/): create, run and close out a workspace, and the day-to-day tasks around them.
- [Control surfaces](/docs/surfaces/): the CLI, dashboard, VS Code, Claude Code, MCP and SDK, and what each can do.
- [Configure](/docs/configure/): machine config, repos, registry fragments, trackers and push events.
- [Extend](/docs/extend/): plug in the tools you already use.
- [Reference](/docs/reference/): the CLI reference, topology, architecture, troubleshooting and known issues.
- [SDK reference](/sdk/): the TypeScript API.


## Why

> I believe the most valuable thing a developer brings is judgment. I built
> Werkmeister so that judgment is the only thing you have to bring.
>
> More time to do the things that humans are good at.

It started with a time difference. Our company opened an office in Pune, India,
and we were hiring to fill it. Lots of new developers, every one of them needing
a working environment before they could write a line of code.

[Read how it started →](/docs/why#how-it-started) <!-- docs-check: ignore (a site route: this page is served at /, not apps/docs-site/) -->
