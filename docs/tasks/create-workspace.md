# Create a workspace

A workspace is a folder with its own git worktrees on a new branch and the issue copied in.

<SurfaceTabs :surfaces="['cli', 'dashboard', 'claude-code', 'mcp']">
<template #cli>

```bash
werkmeister workspace new my-feature --issue-id <issue> --services backend,frontend
```

With no flags it runs an interactive wizard: Esc goes back one question, Ctrl-C aborts. `--browser-form` collects the inputs in the browser form instead. Every flag is in [`werkmeister workspace new`](../cli-reference.md#werkmeister-workspace-new).

By hand, without `workspace new`:

```bash
# 1. Ensure k8s baseline is running
werkmeister infra connect --k8s
werkmeister infra status

# 2. Create your workspace directory (skip if your agent runner already did)
mkdir -p ~/workspace/my-feature
cd ~/workspace/my-feature

# 3. Create worktrees for the repos you'll modify
git -C ~/repos/werkmeister worktree add ~/workspace/my-feature/werkmeister feature/my-feature
```

</template>
<template #dashboard>

1. Open the **New workspace** tab.
2. Enter the issue: the form fetches the other fields from it.
3. Check the fields and press **Create**. It runs the same CLI command the terminal wizard runs.

</template>
<template #claude-code>

1. Open the **Create** tab in the workspaces pane (type `/workspaces` if the pane is closed). It draws the same form as the dashboard.
2. Fill in the issue and the rest, then press **Create**.

</template>
<template #mcp>

Ask Claude to create a workspace. Claude Desktop renders the create form inline in the chat; **Create** hands the result back to the conversation. A client that cannot render MCP App UI opens the browser form instead.

</template>
</SurfaceTabs>

## See also

[CLI](../surfaces/cli.md), [Dashboard](../surfaces/dashboard.md), [Claude Code](../surfaces/claude-code.md), [MCP](../surfaces/mcp.md), [Workspace lifecycle](../workspace-lifecycle.md).
