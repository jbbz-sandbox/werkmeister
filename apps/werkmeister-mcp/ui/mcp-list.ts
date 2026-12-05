/**
 * MCP App (inline `ui://`) entrypoint for the shared workspace UI
 * (werkmeister-ui/workspace-ui) — the main Claude Desktop surface. Rendered
 * inline by hosts that support MCP App UI when the `list-workspaces` tool is
 * called.
 *
 * Same UI as the dashboard's browser build (browser.html); only
 * the transport differs: server tools go through `app.callServerTool` with
 * bare tool names, and external links through `app.openLink` (the webview
 * blocks bare anchors).
 */
import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { initCreateForm } from "werkmeister-ui/create-form";
import { appRoot } from "werkmeister-ui/theme";
import { type HostBridge, initWorkspaceUI } from "werkmeister-ui/workspace-ui";

const app = new App({ name: "Werkmeister Workspaces", version: "0.2.0" });

function textOf(result: CallToolResult): string {
  const part = result.content?.find((c) => c.type === "text") as { text?: string } | undefined;
  return part?.text ?? "Tool call failed.";
}

// The list that opened this view. Some hosts (the Desktop Code tab) refuse the
// view's own server calls with "IPC not available", so the list falls back to it.
let opened: unknown;

const bridge: HostBridge = {
  async callTool(name, args) {
    let res: CallToolResult;
    try {
      res = await app.callServerTool({ name, arguments: args ?? {} });
    } catch (e) {
      if (name === "list-workspaces" && opened) return opened;
      throw e;
    }
    // An error can still carry rows (`status` with Docker down, SW-1423): keep them on the error.
    if (res.isError) throw Object.assign(new Error(textOf(res)), { data: res.structuredContent });
    return res.structuredContent ?? JSON.parse(textOf(res));
  },
  openLink(url) {
    app.openLink({ url }).catch(() => {});
  },
  // No `streamSession`: the ext-apps webview has no localhost origin to hold an
  // SSE socket, so buildChat falls back to claude-transcript polling.
};

function handleHostContextChanged(ctx: McpUiHostContext): void {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
}

app.onteardown = async () => ({});
app.onerror = console.error;
app.onhostcontextchanged = handleHostContextChanged;
// The shared UI fetches its own data via list-workspaces; the opening result is
// kept only as the fallback above.
app.ontoolresult = (result: CallToolResult) => {
  opened = result.structuredContent ?? opened;
};

await app.connect();
const ctx = app.getHostContext();
if (ctx) handleHostContextChanged(ctx);

// ＋ New workspace swaps the list for the create form in this same view: an App can't open
// another `ui://` view, so it calls `create-workspace-form` for the bundle and draws the
// form itself, answering `workspace-form-schema` from that bundle as mcp-app.ts does.
const listRoot = appRoot();
const formHost = document.createElement("div");
formHost.hidden = true;
listRoot.after(formHost);
const showList = () => {
  formHost.hidden = true;
  formHost.replaceChildren();
  listRoot.hidden = false;
};

const list = initWorkspaceUI(bridge, listRoot, {
  onNewWorkspace: async () => {
    listRoot.hidden = true;
    formHost.hidden = false;
    formHost.textContent = "Loading form…";
    try {
      const bundle = await bridge.callTool("create-workspace-form", {});
      const formBridge: HostBridge = {
        ...bridge,
        callTool: (name, args) =>
          name === "workspace-form-schema" ? bundle : bridge.callTool(name, args),
      };
      initCreateForm(formBridge, formHost, {
        onCreated: (text) => {
          void app.updateModelContext({ content: [{ type: "text", text }] }).catch(() => {});
          showList();
          list.reload();
        },
        onCancel: showList,
      });
    } catch (e) {
      formHost.textContent = `Couldn’t open the form: ${(e as Error).message}`;
      formHost.append(
        Object.assign(document.createElement("button"), { textContent: "Back", onclick: showList }),
      );
    }
  },
});
