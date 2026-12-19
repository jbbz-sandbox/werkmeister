# Run a workspace

Up starts a workspace's containers, Stop stops them and keeps the slot, Pause freezes the containers and the agent, and Resume carries on where Pause stopped. See [Pause and resume](../workspace-lifecycle.md#pause-and-resume).

<SurfaceTabs :surfaces="['cli', 'dashboard', 'vscode', 'claude-code']">
<template #cli>

```bash
werkmeister feature up my-feature
werkmeister feature stop my-feature
werkmeister feature pause my-feature
werkmeister feature resume my-feature
```

From code change to tear-down:

```bash
# 4. Make your code changes
cd ~/workspace/my-feature/werkmeister
# ... edit files ...
git add . && git commit -m "WIP"

# 5. Start the feature
cd ~/workspace/werkmeister
werkmeister feature up my-feature

# 6. Set the feature in your browser
# Visit https://frontend.local.werkmeister.io/__werkmeister and enter "my-feature"

# 7. Develop and iterate
werkmeister feature logs my-feature
werkmeister feature restart my-feature  # after code changes if hot-reload doesn't work

# 8. Tear down when done
werkmeister feature down my-feature
```

</template>
<template #dashboard>

Each workspace card has **Up**, **Stop**, **Pause**, **Resume**, **Restart** and **Down**.

</template>
<template #vscode>

In the Werkmeister Workspaces view, run **Up**, **Stop**, **Pause** or **Resume** on a workspace. Each runs the CLI in a terminal named after the workspace.

</template>
<template #claude-code>

On the workspace's card in the pane, the primary action follows the state: **Up** when it is stopped, **Resume** when it is paused. **Stop** and **Pause** sit beside it, and `⋯` holds the rest. The `up`, `stop`, `pause` and `resume` MCP tools do the same from a chat.

</template>
</SurfaceTabs>

`up` and `restart` refuse while a workspace is paused. `stop` keeps the pause. `down` ends it.

## See also

[CLI](../surfaces/cli.md), [Dashboard](../surfaces/dashboard.md), [VS Code](../surfaces/vscode.md), [Claude Code](../surfaces/claude-code.md), [Workspace lifecycle](../workspace-lifecycle.md).
