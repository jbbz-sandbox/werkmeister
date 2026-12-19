# MCP and Claude Desktop

## What it is

The workspace list and the create form rendered inline in a
Claude Desktop chat. Desktop fetches `ui://workspace/mcp-list.html` and
`ui://workspace/mcp-app.html` from the MCP server (`apps/werkmeister-mcp`); both
are the `packages/werkmeister-ui` bundle the dashboard renders, with Desktop as
the transport.

## Where you open it

Ask Claude to list your workspaces, or to create one. A
client that cannot render MCP App UI gets a markdown table and the browser
form instead.

## What you can do

The same list and form as the dashboard, inside the chat:
the cards' lifecycle buttons, ＋ New workspace, which swaps the list for the
form, and Create, which hands the result back to the conversation.

The two captures below are that bundle rendered outside Desktop, so the chat
around it is not shown.

![The workspace list as Desktop renders it inline](../images/uis/mcp-list.png)

![The create form as Desktop renders it inline](../images/uis/mcp-form.png)

## Tasks

- [Create a workspace](../tasks/create-workspace.md)
