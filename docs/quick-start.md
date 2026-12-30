# Quick Start

This page takes you from nothing to a closed workspace: what each step does, and where you're asked to decide.

<FlowDiagram label="The Quick Start flow" :steps="[
  { label: 'setup' },
  { label: 'workspace new' },
  { label: 'session' },
  { label: 'gate', gate: true },
  { label: 'pr open' },
  { label: 'close' },
]" />

## Before you start

`machine setup` checks the first four of these before its first question. If one is missing, it stops without writing anything and names what to install.

- A harness: Claude Code, OpenCode or Codex (see [Harnesses](harnesses.md)). `machine setup` installs werkmeister's plugins into Claude Code, and skips that step with a note if `claude` isn't on your PATH.
- Any OCI container manager with Docker Compose v2: Docker Engine, OrbStack, Docker Desktop or another.
- git.
- Node.js 22 or later.
- Kubernetes is optional: see [Without Kubernetes](topology.md#without-kubernetes). The demo apps `machine setup` offers are the exception: their backend reaches Postgres and Redis through the cluster, so setup offers them only when a kube context is set.

The full list, with licences, is in [Third-party software](third-party.md#required-host-software).

## 1. Set up your machine

```bash
cd ~
npx werkmeister machine setup
```

It installs werkmeister globally from npm, then runs the setup wizard. The wizard asks for your repo and workspace folders, the browser, the ingress domains, your repos' services and your issue tracker. Esc goes back one question. Then it sets up the rest: the Claude Code plugins, a TLS certificate and the `/etc/hosts` entries (it asks for your password for those two). To build it from source, see [Contributing](contributing.md).

It is safe to re-run. `werkmeister machine setup --check` reports what drifted without changing anything.

::: tip
Using Claude Code? It can do this page's setup with you. Install the werkmeister plugin with
`claude plugin marketplace add jbbz-sandbox/werkmeister && claude plugin install werkmeister@werkmeister`,
then run `/werkmeister:setup`. It checks the list above, runs machine setup, adds your repos and creates your first workspace ([the skill](../plugins/werkmeister/skills/setup/SKILL.md)).
:::

::: warning
Don't run the `npx` line inside a checkout of the werkmeister repo. npx runs the checkout's own CLI instead, and nothing is installed.
:::

::: tip
To add your own repo and tracker project, follow [Add a repo and a project](onboarding.md). [Setting up a repo](repo-setup.md) has the fragment checklist.
:::

::: tip
Setting up werkmeister for a whole team? Create an [organization repo](teams.md#the-organization-repo) for your shared standards and projects. There is a [template](https://github.com/jbbz-sandbox/werkmeister-org-template) to start from.
:::

## 2. Create a workspace

```bash
werkmeister workspace new my-feature --issue-id SW-123
```

With no flags it runs an interactive wizard, or you can use the Create tab in the `/workspaces` pane (see [Control surfaces](surfaces/index.md)). Either way you get a folder with its own git worktrees on a new branch and the issue copied in.

## 3. Start a session

Open the workspace in your harness: `cd` into the folder and run `claude`, or press Start on its card in the pane. The agent reads the workspace's instructions and works through the stages.

## 4. Decide at the gate

The agent stops wherever a person has to decide: at the end of each stage, and before a PR opens. Read what it wrote, edit it if needed, then approve: set `status: decided` (a stage) or `status: approved` (a PR file), or reply in chat.

[Workspace lifecycle](workspace-lifecycle.md#the-gate) calls your approval *Approve*, and the checks that run after it *the gate*.

## 5. Open the PR

The agent runs `werkmeister pr open`, which runs the gate's checks again, pushes the branch and opens the PR. You review and merge it.

## 6. Close out

Once the change ships, the agent writes a short post-mortem, then `werkmeister workspace close` closes the issue, removes the workspace and deletes the merged branches.

## Next

- [Add a repo and a project](onboarding.md): your own repo and tracker project, end to end.
- [Setting up a repo](repo-setup.md): register your own repos and their services.
- [Workspace lifecycle](workspace-lifecycle.md): every state from first commit to close-out.
- [Concepts](concepts.md), [CLI reference](cli-reference.md) and [Configuration](configuration.md): how it works, every command, and every config file.
