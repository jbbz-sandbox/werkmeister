/**
 * `workspaces_pane_fill_create_form` (SW-1568). Listed here so `/mcp` shows one werkmeister, not a second one for a
 * tool the plugin registers itself; answered by the plugin's `tool.call` hook, which holds the pane, before a call
 * reaches this server. One that does reach it came from a client with no pane.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

export function registerFormTool(server: McpServer): void {
  server.registerTool(
    "workspaces_pane_fill_create_form",
    {
      title: "Fill the pane's create form",
      description:
        "Claude Code only: answered by the werkmeister plugin's /workspaces pane. " +
        "Fills fields of the pane's Create tab (the New Werkmeister Workspace form), so the person can " +
        "set them from the prompt (e.g. paste a long starting prompt) and review before creating. Opens the pane on " +
        'the Create tab. Each value replaces the field; "" clears it. Fields: issue_id, feature (lowercase-hyphen ' +
        'slug), work_type, context_strategy, autonomous ("true" or "false"), model (an alias like sonnet, or a claude-… id), auto_stop ("true" or "false"), services (a list of choices), labels, group (comma-separated member issue keys of a grouped PR), test_path, task, ' +
        "description, starting_prompt (multi-line). Pass {} as fields to read the current values. Returns what the " +
        "form holds, values it left out and why, and what is still required. It never creates the workspace: the " +
        "person presses Create in the pane.",
      inputSchema: {
        fields: z
          .record(z.string(), z.union([z.string(), z.array(z.string())]))
          .describe("Field key → value: a string, or a list of strings for services."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    () => ({
      isError: true,
      content: [
        {
          type: "text",
          text: "The create form is unavailable here: it needs the werkmeister plugin's /workspaces pane in Claude Code. Nothing was filled in.",
        },
      ],
    }),
  );
}
