# Close out

Every close-out, shipped or abandoned, needs `postmortem.md` at the workspace root first. The werkmeister `postmortem` skill writes it with you. See [Close-out](../workspace-lifecycle.md#close-out).

<SurfaceTabs :surfaces="['cli', 'dashboard', 'vscode', 'claude-code']">
<template #cli>

```bash
# Every PR shipped
werkmeister workspace close

# The work changed no repo
werkmeister workspace close --no-pr "<reason>"

# The work won't ship
werkmeister workspace abandon "<reason>" my-feature
werkmeister workspace abandon "<reason>" --keep-open   # issue back to To Do
```

`--skip-postmortem "<reason>"` closes out without a post-mortem, only when the person says to.

</template>
<template #dashboard>

Press **Close out** on the workspace's card. Without `postmortem.md` it shows the refusal, which says to ask Claude to close out.

</template>
<template #vscode>

In the Werkmeister Workspaces view, close out or abandon the workspace. Without `postmortem.md` it shows the refusal, which says to ask Claude to close out.

</template>
<template #claude-code>

Ask Claude to close out: it runs the `postmortem` skill with you, then closes the workspace once you say yes. The pane's card shows **Close out** as its primary action once every PR shipped. Close-out archives the workspace's Desktop sessions and lists the terminal sessions still open, for you to `/exit`.

</template>
</SurfaceTabs>

## See also

[CLI](../surfaces/cli.md), [Dashboard](../surfaces/dashboard.md), [VS Code](../surfaces/vscode.md), [Claude Code](../surfaces/claude-code.md), [Workspace lifecycle](../workspace-lifecycle.md).
