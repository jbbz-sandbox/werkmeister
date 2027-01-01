/**
 * The tools that came from the dashboard's `workspaces` server (SW-48): issues,
 * PRs, Claude sessions, cluster and Docker probes, and the two MCP App tools
 * whose `ui://` resources Claude Desktop renders inline.
 *
 * Every client gets the same tools. The App tools adapt to the client
 * (`rendersUi`): Desktop gets the bundled HTML, everything else a text or
 * browser fallback. The HTML is this app's build (vite, from werkmeister-ui) and
 * the browser form the dashboard's; the CLI package ships a copy of both in
 * its dist/ (apps/cli/esbuild.mjs).
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  getUiCapability,
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult, ReadResourceResult } from "@modelcontextprotocol/sdk/types.js";
import {
  approvePr,
  type CreateResult,
  checkInTriage,
  createWorkspace,
  fetchIssueCard,
  fetchIssueFormData,
  gatePrs,
  getDockerUi,
  getFormSchema,
  getIssueStatuses,
  getK8sForwardsHealth,
  getKubeContext,
  getOpenPrs,
  getWorkspacePRs,
  getWorkspaceStatuses,
  getWorkspaceUsage,
  launchPrReconcile,
  listWorkspaces,
  openPrs,
  openWorkspace,
  postSlackReviewRequest,
  type RepoPr,
  refinePrompt,
  refreshPrStatus,
  switchKubeContext,
  WorkspaceError,
} from "werkmeister-core";
import { sandboxRoot } from "werkmeister-core/config";
import { waitForDocker } from "werkmeister-core/docker";
import { SandboxError } from "werkmeister-core/errors";
import { ProjectError } from "werkmeister-core/issue_tracker";
import {
  effectiveEntry,
  loadProjects,
  mergeEntry,
  normalizeSite,
  projectRow,
  sharedProjects,
} from "werkmeister-core/projects";
import {
  addProject,
  completeProject,
  incompleteProject,
  isSharedProject,
  projectRaw,
  removeProject,
  setDefaultProject,
  siteEmail,
  siteHasToken,
} from "werkmeister-core/projects_write";
import { collectingReporter, withReporter } from "werkmeister-core/reporter";
import { interceptsSnapshot, statusSnapshot } from "werkmeister-core/status";
import { DASHBOARD, start as startWebApp } from "werkmeister-core/web_servers";
import { z } from "zod";
import { registerClaudeTools } from "./harness/claude/tools.js";
import {
  attachHint,
  clientUiOf,
  launcherOf,
  openedIn,
  type ReqHeaders,
  resolveWorkspace,
  scopeOfHeaders,
  workspaceId,
} from "./lib/feature.js";
import { sharedRead } from "./shared_read.js";
import { headersOf, WORKSPACE_ARG } from "./tools.js";

const RESOURCE_URI = "ui://workspace/mcp-app.html";
const RESOURCE_URI_LIST = "ui://workspace/mcp-list.html";

/** One per process, not per server: `/mcp` builds a server for each request (SW-1305). */
const readStatuses = sharedRead(getWorkspaceStatuses);

/** UI-only tools: the App's own plumbing, hidden from the model (ui-spec § One MCP server). */
const APP_ONLY = { ui: { visibility: ["app"] } };

/** A file from an app's build, else the copy the CLI package ships in its dist/, or null (unbuilt). */
function appFile(app: "werkmeister-mcp" | "werkmeister-dashboard", name: string): string | null {
  try {
    // Relative to apps/cli, not this file: the CLI bundles this server into its own dist/.
    const root = sandboxRoot();
    const files = [path.join(root, "..", app, "dist", name), path.join(root, "dist", name)];
    return files.find((f) => fs.existsSync(f)) ?? null;
  } catch {
    return null;
  }
}

/**
 * Does the connected client render this App's `ui://` resource? Only when it
 * advertised the `io.modelcontextprotocol/ui` capability with our HTML profile
 * during initialize — Claude Desktop — and the HTML exists to serve. Claude
 * Code CLI and the VS Code extension advertise nothing and get the fallback.
 */
function rendersUi(server: McpServer, html: string, headers: ReqHeaders): boolean {
  // Behind the stdio proxy the daemon's stateless /mcp never sees the client's initialize.
  const mimeTypes =
    clientUiOf(headers) ?? getUiCapability(server.server.getClientCapabilities())?.mimeTypes;
  return (
    Boolean(mimeTypes?.includes(RESOURCE_MIME_TYPE)) && appFile("werkmeister-mcp", html) !== null
  );
}

function readAppHtml(name: string): string {
  const file = appFile("werkmeister-mcp", name);
  if (file === null) {
    throw new Error(`${name} is not built here — run \`pnpm run build\` in apps/werkmeister-mcp.`);
  }
  return fs.readFileSync(file, "utf-8");
}

function fail(e: unknown): CallToolResult {
  const message =
    e instanceof WorkspaceError || e instanceof SandboxError
      ? e.message
      : `Unexpected error: ${(e as Error).message}`;
  return { isError: true, content: [{ type: "text", text: message }] };
}

/** The session tools also take the PR chat's `reconcile:<repo>-<number>` keys, which name no workspace. */
const SESSION_ARG = {
  workspace: z
    .string()
    .optional()
    .describe(
      "Workspace directory name or feature name, or a `reconcile:<repo>-<number>` key from " +
        "pr-reconcile. Defaults to the X-Werkmeister-Feature header on the connection.",
    ),
};

function sessionKey(explicit: string | undefined, extra: unknown): string {
  const id = workspaceId(explicit, headersOf(extra));
  return id.startsWith("reconcile:") ? id : resolveWorkspace(id, undefined).name;
}

/** Render a {@link createWorkspace} result as the text shown back to the model. */
function formatCreateResult(result: CreateResult): string {
  let openLine: string;
  if (result.opened) {
    openLine = "Launched VS Code on the workspace.";
  } else if (result.openNote) {
    openLine = result.openNote;
  } else {
    openLine = result.workspacePath ? `Open with: code "${result.workspacePath}"` : "";
  }
  const head = result.workspacePath
    ? `Created workspace at ${result.workspacePath}`
    : "Workspace command completed.";
  return `${head}\nRan: ${result.command}\n\n${result.output}\n${openLine}`.trim();
}

/** Render the workspace list as a markdown table (non-UI clients). */
function renderWorkspaceTable(result: Awaited<ReturnType<typeof listWorkspaces>>): string {
  if (!result.workspaces.length) return `No workspaces found in ${result.root}.`;
  const rows = result.workspaces.map((w) => {
    const issue = w.issueId && w.issueUrl ? `[${w.issueId}](${w.issueUrl})` : w.issueId || "—";
    return `| [${w.name}](${w.vscodeUri}) | ${issue} |`;
  });
  return (
    `Workspaces in ${result.root} (click a name to open in VS Code):\n\n` +
    `| Workspace | Issue |\n| --- | --- |\n` +
    rows.join("\n") +
    `\n\nFor the interactive dashboard (status, PRs, actions, chat), call the ` +
    `\`open-workspaces-ui\` tool.`
  );
}

/** Open the user's default browser at `url`, detached and best-effort. */
function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  spawn(cmd, args, { detached: true, stdio: "ignore" })
    .on("error", () => {})
    .unref();
}

type FormCliOutcome =
  | { status: "cancelled" | "timeout" }
  | { status: "error"; message: string }
  | {
      status: "submitted";
      create: { ok: true; result: CreateResult } | { ok: false; error: string };
    };

/**
 * The browser form for a client that can't render `ui://`: the dashboard's
 * `form-cli.js` (what `werkmeister workspace new --browser-form` runs) serves the
 * form on localhost, waits for submit or cancel, creates the workspace and
 * prints one JSON outcome.
 */
function runFormCli(
  cli: string,
  issue: string,
  open: boolean | undefined,
): Promise<FormCliOutcome> {
  const args = [cli, ...(issue ? ["--issue", issue] : []), ...(open ? ["--open"] : [])];
  return new Promise((resolve) => {
    // stdout carries the outcome; its progress goes to our stderr, never to a stdio JSON-RPC stdout.
    const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("error", (e) => resolve({ status: "error", message: e.message }));
    child.on("close", () => {
      try {
        resolve(JSON.parse(out.trim().split("\n").pop() ?? ""));
      } catch {
        resolve({ status: "error", message: `The form exited without an outcome: ${out.trim()}` });
      }
    });
  });
}

export function registerWorkspaceTools(server: McpServer): void {
  // --- App tool: collect inputs, then create -------------------------------
  // Desktop draws the bundled form inline from the RJSF bundle this returns, and
  // the form calls `create-workspace` itself. Other clients get the same form in
  // the browser through form-cli.js, which creates the workspace on submit.
  registerAppTool(
    server,
    "create-workspace-form",
    {
      title: "New Werkmeister Workspace",
      annotations: { readOnlyHint: false },
      description:
        "Open the New Werkmeister Workspace form and create the workspace from it (git worktrees on a " +
        "<user>/<workspace> branch under $WERKMEISTER_WORKSPACES_ROOT, then init-workspace). With an " +
        "`issue_id` the issue is fetched and stored in `.werkmeister/issue.md` (the create fails if it " +
        "can't be read). The form renders inline where the client supports MCP App UI (Claude " +
        "Desktop), otherwise in the user's browser. Fields come from the same prompt definitions " +
        "as the terminal wizard. Pass an issue ID or URL as `issue` to pre-fill. To create without " +
        "a form, call `create-workspace`.",
      inputSchema: {
        issue: z
          .string()
          .optional()
          .describe(
            "Issue ID or URL in the project's issue tracker (see `werkmeister project list`). When set, " +
              "the issue is fetched and used to pre-fill the form (feature, issue_id, task, " +
              "description, starting_prompt).",
          ),
        open: z
          .boolean()
          .optional()
          .describe("Launch VS Code on the new workspace (default true). Browser-form path only."),
      },
      _meta: { ui: { resourceUri: RESOURCE_URI } },
    },
    async (args, extra): Promise<CallToolResult> => {
      try {
        const issueRef = typeof args?.issue === "string" ? args.issue.trim() : "";
        if (rendersUi(server, "mcp-app.html", headersOf(extra))) {
          const bundle = await getFormSchema();
          let note = "";
          if (issueRef) {
            const issueData = await fetchIssueFormData(issueRef);
            bundle.formData = { ...bundle.formData, ...issueData };
            const filledKey = typeof issueData.issue_id === "string" ? issueData.issue_id : "";
            note = filledKey
              ? ` Pre-filled from ${filledKey}; review before creating.`
              : ` Couldn't read an issue from “${issueRef}”.`;
          }
          return {
            content: [
              {
                type: "text",
                text:
                  "Opening the workspace form. Fill it in to create a new " +
                  "workspace (worktrees + branch + init-workspace)." +
                  note,
              },
            ],
            structuredContent: bundle as unknown as Record<string, unknown>,
          };
        }

        const cli = appFile("werkmeister-dashboard", "form-cli.js");
        if (cli === null) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text:
                  "The browser form is not built here (apps/werkmeister-dashboard). " +
                  "Call `create-workspace` with the fields as `formData`.",
              },
            ],
          };
        }
        // The form's "Open in VS Code" checkbox wins over this default.
        const outcome = await runFormCli(cli, issueRef, args?.open ?? true);
        switch (outcome.status) {
          case "cancelled":
            return {
              content: [
                { type: "text", text: "Workspace creation cancelled — nothing was created." },
              ],
            };
          case "timeout":
            return {
              content: [
                {
                  type: "text",
                  text: "The workspace form timed out — nothing was created. Re-run to try again.",
                },
              ],
            };
          case "error":
            return { isError: true, content: [{ type: "text", text: outcome.message }] };
        }
        if (!outcome.create.ok) {
          return { isError: true, content: [{ type: "text", text: outcome.create.error }] };
        }
        return {
          content: [{ type: "text", text: formatCreateResult(outcome.create.result) }],
          structuredContent: outcome.create.result as unknown as Record<string, unknown>,
        };
      } catch (e) {
        return fail(e);
      }
    },
  );

  // --- Worker tool: called by the form to actually create the workspace -----
  // A plain tool (no UI of its own); the form invokes it via app.callServerTool.
  server.registerTool(
    "create-workspace",
    {
      title: "Create Workspace",
      description:
        "Create the workspace through `createWorkspace` in this process " +
        "(worktrees + branch + init-workspace); with an `issue_id` the issue is fetched and " +
        "stored in `.werkmeister/issue.md` (the create fails if it can't be read). Called by the New Werkmeister " +
        "Workspace form; can also be invoked directly.",
      inputSchema: {
        formData: z
          .record(z.string(), z.unknown())
          .describe(
            "Submitted form fields (feature, services[], issue_id, test_path, task, …). " +
              "Holds the form's fields, same keys as the CLI flags; `feature` is required.",
          ),
        open: z
          .boolean()
          .optional()
          .describe("Launch VS Code on the new workspace (default false)."),
      },
      annotations: { readOnlyHint: false },
      outputSchema: z.object({
        command: z.string(),
        output: z.string(),
        workspacePath: z.string().nullable(),
        opened: z.boolean(),
        openNote: z.string().optional(),
      }),
    },
    async (args): Promise<CallToolResult> => {
      try {
        // false by default: a headless or container caller has no desktop to open it on.
        const result = await createWorkspace(args.formData ?? {}, { open: args.open ?? false });
        return {
          content: [{ type: "text", text: formatCreateResult(result) }],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (e) {
        return fail(e);
      }
    },
  );

  // --- Worker tool: hand the RJSF form bundle to the browser dashboard -------
  // Data-only sibling of `create-workspace-form`: returns the exact same bundle
  // (`getFormSchema`) as structuredContent, with no UI
  // of its own. The browser dashboard's "New workspace" tab fetches this, then
  // renders the form and calls `create-workspace` on submit — so create + list
  // live on one page without the localhost-form's separate throwaway server.
  server.registerTool(
    "workspace-form-schema",
    {
      title: "Workspace Form Schema",
      description:
        "Return the New Werkmeister Workspace form definition (RJSF schema/uiSchema/formData/title), " +
        "built from the terminal wizard's prompt definitions. Data-only; used by the browser dashboard's " +
        "create-workspace tab.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
      outputSchema: z.object({
        schema: z.record(z.string(), z.unknown()),
        uiSchema: z.record(z.string(), z.unknown()),
        formData: z.record(z.string(), z.unknown()),
        title: z.string(),
      }),
      _meta: APP_ONLY,
    },
    async (): Promise<CallToolResult> => {
      try {
        const bundle = await getFormSchema();
        return {
          content: [{ type: "text", text: `Loaded the New Workspace form (${bundle.title}).` }],
          structuredContent: bundle as unknown as Record<string, unknown>,
        };
      } catch (e) {
        return fail(e);
      }
    },
  );

  // --- Worker tool: map an issue to New-workspace form fields ---------------
  // The browser dashboard's create form calls this from its "Fetch from
  // <tracker>" button to populate fields live. Reuses the exact
  // fetchIssueFormData `create-workspace-form` uses for open-time `issue` prefill,
  // so button and arg agree. Best-effort: returns { issue_id } alone when the
  // lookup fails.
  server.registerTool(
    "issue-form-data",
    {
      title: "Issue → Form Fields",
      description:
        "Distil an issue from the project's issue tracker into New Werkmeister Workspace form fields " +
        "(issue_id, feature, task, description, starting_prompt, suggested services) from an issue " +
        "ID or URL. Best-effort; returns just { issue_id } if the lookup fails. Called by the " +
        "form's “Fetch from <tracker>” button.",
      inputSchema: {
        ref: z.string().describe("An issue ID or URL, or any string containing one."),
      },
      annotations: { readOnlyHint: true },
      outputSchema: z.object({ formData: z.record(z.string(), z.unknown()) }),
      _meta: APP_ONLY,
    },
    async (args): Promise<CallToolResult> => {
      try {
        const formData = await fetchIssueFormData(args.ref);
        const key = typeof formData.issue_id === "string" ? formData.issue_id : "";
        const text = key ? `Loaded form fields from ${key}.` : `No issue found in “${args.ref}”.`;
        return { content: [{ type: "text", text }], structuredContent: { formData } };
      } catch (e) {
        return fail(e);
      }
    },
  );

  // --- Worker tool: refine the starting-prompt draft via the `claude` CLI ----
  // Called by the form's "Refine this prompt" button. The MCP host here doesn't
  // implement `sampling/createMessage`, so the completion runs locally through
  // the `claude` CLI (same machine + account as Claude Desktop).
  server.registerTool(
    "refine-prompt",
    {
      title: "Refine Prompt",
      description:
        "Rewrite a starting-prompt draft via the local `claude` CLI. Called by the " +
        "New Werkmeister Workspace form's “Refine this prompt” button; returns the rewrite.",
      inputSchema: {
        text: z.string().describe("The current prompt text to refine."),
        instruction: z
          .string()
          .optional()
          .describe("How to rewrite it — the field's ui:options.refineInstruction."),
        formData: z
          .record(z.string(), z.unknown())
          .optional()
          .describe(
            "Current state of the workspace form (all populated inputs) — embedded as " +
              "background context, alongside the service registry, to ground the rewrite.",
          ),
      },
      annotations: { readOnlyHint: false },
      outputSchema: z.object({ refined: z.string() }),
      _meta: APP_ONLY,
    },
    async (args): Promise<CallToolResult> => {
      try {
        const refined = await refinePrompt(args.text ?? "", args.instruction ?? "", args.formData);
        return {
          content: [{ type: "text", text: refined }],
          structuredContent: { refined },
        };
      } catch (e) {
        return fail(e);
      }
    },
  );

  // --- App tool: list workspaces (inline table UI, or markdown fallback) -----
  // Like `create-workspace-form`, this adapts to the client (see `rendersUi`):
  //   • Desktop renders the bundled table UI (mcp-list.html) inline via `_meta.ui`;
  //     rows open in VS Code (`open-workspace`) or link to their issue.
  //   • Claude Code CLI / VS Code get a markdown table instead (their link
  //     renderers ignore `vscode://`, so they should call `open-workspace`).
  // Both paths return the same structuredContent, so the model always sees the list.
  registerAppTool(
    server,
    "list-workspaces",
    {
      title: "List Werkmeister Workspaces",
      description:
        "List the workspaces under $WERKMEISTER_WORKSPACES_ROOT (workspace name + issue). " +
        "Renders an interactive table inline where the client supports MCP App UI (Claude " +
        "Desktop), otherwise a markdown table. To open one in VS Code, call `open-workspace` " +
        "with the name.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
      outputSchema: z.object({
        root: z.string(),
        workspaces: z.array(
          z.object({
            name: z.string(),
            path: z.string(),
            vscodeUri: z.string(),
            issueId: z.string().nullable(),
            issueUrl: z.string().nullable(),
            labels: z.array(z.string()),
            model: z.string().nullable(),
            task: z.string().nullable(),
            workType: z.string().nullable(),
            lifecycle: z.string(),
          }),
        ),
      }),
      _meta: { ui: { resourceUri: RESOURCE_URI_LIST } },
    },
    async (_args, extra): Promise<CallToolResult> => {
      try {
        const result = await listWorkspaces();
        // Inline-UI hosts (Desktop): the `ui://` table reads structuredContent;
        // keep the text terse. Others get the full markdown table.
        const text = rendersUi(server, "mcp-list.html", headersOf(extra))
          ? `${result.workspaces.length} workspace(s) in ${result.root}.`
          : renderWorkspaceTable(result);
        return {
          content: [{ type: "text", text }],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (e) {
        return fail(e);
      }
    },
  );

  // --- Tool: open the workspaces dashboard in a browser ---------------------
  // Browser fallback for the inline table UI: hosts that can't render `ui://`
  // (Claude Code CLI, VS Code) get the full dashboard in a browser tab. It is
  // the managed server `connect` starts, so the URL is always the same one.
  server.registerTool(
    "open-workspaces-ui",
    {
      title: "Open Workspaces Dashboard in Browser",
      description:
        "Open the interactive Werkmeister Workspaces dashboard in the user's default browser — the " +
        "same UI Claude Desktop renders inline, as a fallback for hosts that don't render MCP App " +
        "UI. Starts the localhost dashboard on port 3001 if it isn't running, and returns its URL.",
      inputSchema: {},
      annotations: { readOnlyHint: false },
      outputSchema: z.object({ url: z.string() }),
    },
    async (): Promise<CallToolResult> => {
      try {
        const reporter = collectingReporter();
        if (!(await withReporter(reporter, () => startWebApp(DASHBOARD, false)))) {
          throw new WorkspaceError(`Could not start the workspaces dashboard:\n${reporter.text()}`);
        }
        const url = `http://127.0.0.1:${DASHBOARD.port}/`;
        openBrowser(url);
        return {
          content: [{ type: "text", text: `Opened the workspaces dashboard at ${url}` }],
          structuredContent: { url },
        };
      } catch (e) {
        return fail(e);
      }
    },
  );

  // --- Tool: open a workspace in VS Code ------------------------------------
  server.registerTool(
    "open-workspace",
    {
      title: "Open Workspace in VS Code",
      description: "Launch VS Code on a workspace directory under $WERKMEISTER_WORKSPACES_ROOT. ",
      inputSchema: {
        ...WORKSPACE_ARG,
      },
      annotations: { readOnlyHint: false },
      outputSchema: z.object({ path: z.string() }),
    },
    async (args, extra): Promise<CallToolResult> => {
      try {
        const { path: opened } = await openWorkspace(
          resolveWorkspace(args.workspace, headersOf(extra)).name,
        );
        return {
          content: [{ type: "text", text: `Opened ${opened} in VS Code.` }],
          structuredContent: { path: opened },
        };
      } catch (e) {
        return fail(e);
      }
    },
  );

  // --- Tool: pull-request status per workspace repo -------------------------
  // Repo worktrees + each one's PR (via `gh`); the table fills the PRs column
  // asynchronously so the network calls don't block the initial render.
  server.registerTool(
    "workspace-prs",
    {
      title: "Workspace Pull Requests",
      description:
        "For every workspace, list its repo worktrees and the open/merged/closed PR for each " +
        "one's branch (via the `gh` CLI). Best-effort — a repo with no PR (or when `gh` is " +
        "unavailable) reports a null PR.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
      outputSchema: z.object({
        workspaces: z.array(
          z.object({
            name: z.string(),
            repos: z.array(
              z.object({
                repo: z.string(),
                branch: z.string().nullable(),
                url: z.string().nullable(),
                state: z.enum(["OPEN", "MERGED", "CLOSED"]).nullable(),
                title: z.string().nullable(),
                labels: z.array(z.string()),
                ci: z.enum(["pass", "running", "fail"]).nullable(),
                failingChecks: z.number(),
                unread: z.boolean().optional(),
                draft: z.boolean().optional(),
                mergeable: z.enum(["MERGEABLE", "CONFLICTING", "UNKNOWN"]).nullable().optional(),
                review: z
                  .enum(["APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED"])
                  .nullable()
                  .optional(),
                behind: z.boolean().optional(),
                queuePosition: z.number().optional(),
                ciAt: z.string().nullable().optional(),
                reviewAt: z.string().nullable().optional(),
              }),
            ),
            // SW-487: the PR items a card lists after `status`'s own.
            needs: z.array(
              z
                .object({
                  id: z.string(),
                  kind: z.string(),
                  what: z.string(),
                  since: z.string().nullable(),
                  action: z.string(),
                  source: z.string(),
                })
                .passthrough(),
            ),
            phaseDetail: z.string().nullable(),
          }),
        ),
      }),
    },
    async (): Promise<CallToolResult> => {
      try {
        const workspaces = await getWorkspacePRs();
        const text =
          workspaces
            .map((w) => {
              const state = (r: RepoPr) =>
                r.queuePosition ? `QUEUED #${r.queuePosition}` : r.state;
              const repos = w.repos
                .map((r) => `${r.repo}${r.state ? ` [${state(r)}]` : ""}`)
                .join(", ");
              return `${w.name}: ${repos || "(no repos)"}`;
            })
            .join("\n") || "No workspaces.";
        return {
          content: [{ type: "text", text }],
          structuredContent: { workspaces } as unknown as Record<string, unknown>,
        };
      } catch (e) {
        return fail(e);
      }
    },
  );

  // --- Tool: current issue status for a batch of issue refs ------------------
  // One tracker lookup for all refs; the table fills the issue status badges
  // asynchronously (same fill-in pattern as workspace-prs).
  server.registerTool(
    "issue-statuses",
    {
      title: "Issue Statuses",
      description:
        "Fetch the current status name for a batch of issue IDs in the project's issue tracker " +
        "in one lookup. Best-effort: issues that can't be fetched are omitted from the result.",
      inputSchema: {
        refs: z.array(z.string()).describe("Issue IDs in the configured tracker."),
        refresh: z
          .boolean()
          .optional()
          .describe("Bypass the cache and re-fetch every issue from the tracker."),
      },
      annotations: { readOnlyHint: true },
      outputSchema: z.object({ statuses: z.record(z.string(), z.string()) }),
      _meta: APP_ONLY,
    },
    async (args): Promise<CallToolResult> => {
      try {
        const statuses = await getIssueStatuses(args.refs ?? [], { refresh: args.refresh });
        const text =
          Object.entries(statuses)
            .map(([k, s]) => `${k}: ${s}`)
            .join("\n") || "No statuses found.";
        return {
          content: [{ type: "text", text }],
          structuredContent: { statuses } as unknown as Record<string, unknown>,
        };
      } catch (e) {
        return fail(e);
      }
    },
  );

  // An `Issue` (werkmeister-core/issue_tracker): the `issue` card and pr-reconcile's issue.
  const issueSchema = z.object({
    ref: z.string(),
    title: z.string().optional(),
    status: z.string().optional(),
    type: z.string().optional(),
    assignee: z.string().optional(),
    description: z.string().optional(),
    url: z.string().optional(),
    comments: z
      .array(z.object({ author: z.string(), created: z.string().optional(), body: z.string() }))
      .optional(),
  });

  // --- Tool: open PRs across the org (dashboard "Open Pull Requests" tab) -----
  const openPrSchema = z.object({
    url: z.string(),
    repo: z.string(),
    number: z.number(),
    title: z.string(),
    author: z.string(),
    body: z.string(),
    labels: z.array(z.string()),
    reviewStatus: z.enum(["APPROVED", "CHANGES_REQUESTED", "DISMISSED", "PENDING"]),
    failingChecks: z.number(),
    outOfDate: z.boolean(),
    hasApprovalLabel: z.boolean(),
    issueId: z.string().nullable(),
    issueUrl: z.string().nullable(),
    isDraft: z.boolean(),
  });
  server.registerTool(
    "open-prs",
    {
      title: "Open Pull Requests",
      description:
        "List open PRs across the GitHub org (younger than 30 days): my own PRs and other " +
        "members' ready-for-human-approval PRs, each with review/check/label state and its issue " +
        "ID. Best-effort — a PR whose details can't be read degrades to a stub card.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
      outputSchema: z.object({
        me: z.string(),
        mine: z.array(openPrSchema),
        others: z.array(openPrSchema),
      }),
    },
    async (): Promise<CallToolResult> => {
      try {
        const result = await getOpenPrs();
        const text = `Open PRs — mine: ${result.mine.length}, ready-for-approval: ${result.others.length}.`;
        return {
          content: [{ type: "text", text }],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (e) {
        return fail(e);
      }
    },
  );

  // --- Tool: approve a PR (gh pr review --approve; no label change) -----------
  server.registerTool(
    "pr-approve",
    {
      title: "Approve Pull Request",
      description:
        "Approve a pull request via `gh pr review <url> --approve`. Does not change labels.",
      inputSchema: { url: z.string().describe("The pull request URL.") },
      annotations: { readOnlyHint: false },
      outputSchema: z.object({ ok: z.literal(true) }),
    },
    async (args): Promise<CallToolResult> => {
      try {
        const result = await approvePr(args.url);
        return {
          content: [{ type: "text", text: `Approved ${args.url}.` }],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (e) {
        return fail(e);
      }
    },
  );

  // --- Tool: ask for review on a PR (message Slack channel) -------------------
  server.registerTool(
    "ask-pr-review",
    {
      title: "Ask for PR Review",
      description:
        "Message the configured Slack channel to request a review of this pull request. " +
        "The message includes the PR URL, title, and author.",
      inputSchema: {
        url: z.string().describe("The pull request URL."),
        title: z.string().optional().describe("The PR title, for a readable message."),
        author: z.string().optional().describe("The PR author's login."),
      },
      annotations: { readOnlyHint: false },
      outputSchema: z.object({ ok: z.literal(true) }),
    },
    async (args): Promise<CallToolResult> => {
      try {
        const who = args.author ? ` (by ${args.author})` : "";
        const text = `Review requested${who}: ${args.title ?? ""} ${args.url}`.trim();
        const channel = await postSlackReviewRequest(text);
        return {
          content: [
            { type: "text", text: `Review request sent to Slack (${channel}) for ${args.url}.` },
          ],
          structuredContent: { ok: true },
        };
      } catch (e) {
        return fail(e);
      }
    },
  );

  // --- Tool: fetch a compact issue card (best-effort) -------------------------
  server.registerTool(
    "issue",
    {
      title: "Issue Card",
      description:
        "Fetch a compact issue card (ref, title, status, type, assignee, description, url, comments) " +
        "from the project's issue tracker for an issue ID or any string containing one. " +
        "Best-effort: returns `{ ref }` alone if the lookup fails.",
      inputSchema: {
        ref: z.string().describe("An issue ID or URL, or any string containing one."),
      },
      annotations: { readOnlyHint: true },
      outputSchema: issueSchema,
    },
    async (args): Promise<CallToolResult> => {
      try {
        const result = await fetchIssueCard(args.ref);
        const text = result.title ? `${result.ref}: ${result.title}` : result.ref || "No issue.";
        return {
          content: [{ type: "text", text }],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (e) {
        return fail(e);
      }
    },
  );

  // --- Tool: launch a background PR-reconcile Claude session -----------------
  server.registerTool(
    "pr-reconcile",
    {
      title: "Reconcile PR with Issue",
      description:
        "Gather a PR's issue, description, and diff, then launch a headless, tool-restricted " +
        "`claude -p` session (context handed off at spawn) in a background Terminal window (tmux when not on macOS; or a " +
        "VS Code terminal when the calling session runs in VS Code: `TERM_PROGRAM=vscode`, " +
        "`CLAUDE_CODE_ENTRYPOINT=claude-vscode`, or `WERKMEISTER_LAUNCHER=vscode`) to reconcile the two. Returns " +
        "the `sessionKey` the dashboard chat panel streams from (a `reconcile:<repo>-<number>` key).",
      inputSchema: {
        url: z.string().describe("The pull request URL to reconcile."),
        issueRef: z
          .string()
          .optional()
          .describe("Issue ID hint; inferred from the PR when omitted."),
      },
      annotations: { readOnlyHint: false },
      outputSchema: z.object({
        sessionKey: z.string(),
        slug: z.string(),
        issue: issueSchema,
        launcher: z.enum(["terminal", "vscode"]),
        attach: z.string().optional(),
      }),
    },
    async (args, extra): Promise<CallToolResult> => {
      try {
        const result = await launchPrReconcile(
          args.url,
          args.issueRef,
          launcherOf(headersOf(extra)),
        );
        return {
          content: [
            {
              type: "text",
              text: `Launched reconcile session ${result.sessionKey} for ${args.url} in ${openedIn(result)}.${attachHint(result)}`,
            },
          ],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (e) {
        return fail(e);
      }
    },
  );

  // --- Tools: the workspace PR lifecycle (docs/workspace-lifecycle.md) -------
  server.registerTool(
    "workspace-pr",
    {
      title: "Workspace PR: gate, open, status",
      description:
        "The only way to open a PR from a workspace — use it instead of `gh pr create`, " +
        "`/create-pr` or `finishing-a-development-branch`. `gate` runs the pre-PR gate; `open` gates " +
        "each PR file at `status: approved`, pushes, opens the PR and records its URL; `status` records " +
        "merged / shipped / closed from GitHub and release tags.",
      inputSchema: {
        ...WORKSPACE_ARG,
        action: z.enum(["gate", "open", "status"]),
        repo: z.string().optional().describe("Only this code worktree's PR file."),
      },
      annotations: { readOnlyHint: false },
      outputSchema: z.object({
        ok: z.boolean(),
        lines: z.array(z.string()),
        gates: z
          .array(
            z.object({
              pr: z.string(),
              ok: z.boolean(),
              checks: z.array(
                z.object({
                  name: z.string(),
                  ok: z.boolean(),
                  detail: z.string(),
                  retry: z.literal(true).optional(),
                }),
              ),
            }),
          )
          .optional(),
      }),
    },
    async (args, extra): Promise<CallToolResult> => {
      try {
        const ws = resolveWorkspace(args.workspace, headersOf(extra)).dir;
        if (args.action === "gate" || args.action === "open") await waitForDocker();
        const result =
          args.action === "gate"
            ? await gatePrs(ws, args.repo)
            : args.action === "open"
              ? await openPrs(ws, args.repo)
              : { ok: true, lines: (await refreshPrStatus(ws)).lines };
        return {
          isError: !result.ok,
          content: [{ type: "text", text: result.lines.join("\n") }],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (e) {
        return fail(e);
      }
    },
  );

  // --- Tool: live container status for all workspaces -----------------------
  // One `docker ps` sweep; the dashboard polls it every 5 s. The host snapshot
  // probes every k8s forward in turn, so it waits for `detail`.
  server.registerTool(
    "status",
    {
      title: "Werkmeister status",
      description:
        "Report live container status for every workspace (up / partial / stopped / down) and the " +
        "shared infra, from a single `docker ps` sweep matched to each workspace's Compose project, " +
        "with each workspace's agent state. With `detail: true`, also everything `werkmeister feature status` " +
        "knows (as `host`): infrastructure containers, the host web servers, k8s forward health, " +
        "every feature's slot and containers, and telepresence intercepts. When the Docker engine " +
        "can't be reached, returns an error naming the cause, with the workspace rows (state " +
        "`unknown`, agent state still filled) and no `host`.",
      inputSchema: {
        detail: z
          .boolean()
          .optional()
          .describe(
            "Add the host-wide `werkmeister feature status` snapshot. Slower: it probes every k8s forward.",
          ),
        maxAgeMs: z
          .number()
          .optional()
          .describe("For pollers: accept a sweep up to this old. Left out: sweep now."),
      },
      annotations: { readOnlyHint: true },
      outputSchema: z.object({
        infra: z.object({
          state: z.enum(["up", "partial", "down", "unknown"]),
          running: z.number(),
          total: z.number(),
          services: z.array(
            z.object({
              name: z.string(),
              state: z.enum(["healthy", "starting", "unhealthy", "running", "down"]),
            }),
          ),
        }),
        // Loose: WorkspaceStatus carries more than the fields listed here, and an SDK
        // client that ran tools/list rejects extra keys on a strict object.
        statuses: z.array(
          z.looseObject({
            name: z.string(),
            project: z.string().nullable(),
            state: z.enum(["up", "partial", "stopped", "paused", "down", "unknown"]),
            running: z.number(),
            total: z.number(),
            slot: z.number().nullable(),
            ports: z.string().nullable(),
            services: z.array(
              z.object({
                name: z.string(),
                state: z.enum(["healthy", "starting", "unhealthy", "running", "down"]),
              }),
            ),
            claude: z.object({ state: z.enum(["running", "done", "failed", "idle"]) }),
            paused: z.object({ at: z.string(), containers: z.array(z.string()) }).nullable(),
            resumeNudge: z.boolean(),
            heldWakes: z.array(z.object({ session: z.string(), at: z.string() })),
            // SW-487: what the card shows; PR items come from `workspace-prs`.
            workspaceState: z.object({
              phase: z.object({ id: z.string(), label: z.string(), stage: z.string().nullable() }),
              activity: z.object({
                id: z.string(),
                label: z.string(),
                since: z.string().nullable(),
                session: z.string().nullable(),
              }),
              needs: z.array(
                z
                  .object({
                    id: z.string(),
                    kind: z.string(),
                    what: z.string(),
                    since: z.string().nullable(),
                    action: z.string(),
                    source: z.string(),
                  })
                  .passthrough(),
              ),
              // SW-558: the card's one word (working, needs-you, done, idle), formerly `claude.agent`.
              agent: z.object({ id: z.string(), since: z.string().nullable() }),
              // SW-1007: idle, capacity-wait, crash-loop or session-died; a person's need alone is not stalled.
              stalled: z.object({ reason: z.string(), since: z.string().nullable() }).nullable(),
              oldestNeedMs: z.number().nullable(),
            }),
          }),
        ),
        host: z.record(z.string(), z.unknown()).optional(),
        code: z.string().optional(),
      }),
    },
    async (args, extra): Promise<CallToolResult> => {
      try {
        const all = await readStatuses(args.maxAgeMs);
        // A per-workspace token sees its own workspace only (SW-184).
        const scope = scopeOfHeaders(headersOf(extra));
        const { infra } = all;
        const statuses = scope ? all.statuses.filter((s) => s.name === scope) : all.statuses;
        // An unreadable Engine is an error naming its cause, not every workspace "unknown"; the rows
        // still ride along, so a dashboard keeps who needs you while Docker is down (SW-1423).
        if (all.engineError)
          return {
            ...fail(new WorkspaceError(all.engineError)),
            // The code rides here: `/api/tool` reads it to tell a client why.
            structuredContent: { code: "DOCKER_UNREACHABLE", statuses, infra } as unknown as Record<
              string,
              unknown
            >,
          };
        const host =
          args.detail && !scope
            ? { ...(await statusSnapshot()), telepresence: await interceptsSnapshot() }
            : undefined;
        type State = (typeof statuses)[number]["workspaceState"];
        const claudeNote = ({ agent, activity: act }: State): string =>
          agent.id === "idle"
            ? ""
            : ` · claude: ${agent.id === "needs-you" ? "needs you" : agent.id}` +
              // What keeps it working after its turn ended: a background shell, a queue place (SW-681).
              (act.id !== "idle" && act.id !== "thinking" ? ` · ${act.label}` : "");
        const wsText = statuses
          .map((s) => {
            const counts = s.total ? ` (${s.running}/${s.total})` : "";
            // A held session's last state (needs you, working) is not news while paused.
            return `${s.name}: ${s.state}${counts}${s.paused ? "" : claudeNote(s.workspaceState)}`;
          })
          .join("\n");
        const text = `infra: ${infra.state}${infra.total ? ` (${infra.running}/${infra.total})` : ""}\n${wsText || "No workspaces."}`;
        return {
          content: [{ type: "text", text: host ? `${text}\n\n${JSON.stringify(host)}` : text }],
          structuredContent: { statuses, infra, host } as unknown as Record<string, unknown>,
        };
      } catch (e) {
        return fail(e);
      }
    },
  );

  // --- Tool: check-in triage --------------------------------------------------
  // The check-in skill's step 1 in one call. Plain JSON on purpose: no `_meta.ui`,
  // so a sweep from the root session never renders the workspaces table inline.
  server.registerTool(
    "check-in",
    {
      title: "Check-in Triage",
      annotations: { readOnlyHint: false },
      description:
        "One sweep for the check-in skill: every workspace's labels, container and Claude " +
        "state, proposed stage gates, and whether its transcript changed since the last " +
        "check-in, plus its `lifecycle`, `paused` and `prs` (repo, url, status, `release`). " +
        "A paused workspace is never a candidate or ready to close. First ships " +
        "merged PRs a release tag now contains, as `pr status` does. Drops `skip` workspaces " +
        "(and non-`focus` ones when any carry `focus`), names the `candidates` that need a " +
        "courier and the `readyToClose` ones (shipped or abandoned, no Claude turn working). " +
        "Each row's `workspaceState` is the card's phase, activity and needs-you list. " +
        "When every focus workspace has merged and one still waits for a release, `release` " +
        "names each repo's open Changesets version PR, its changesets and CI; it never merges it. " +
        "Marks now as the last check-in.",
      inputSchema: {},
    },
    async (): Promise<CallToolResult> => {
      try {
        const result = await checkInTriage();
        return {
          content: [{ type: "text", text: JSON.stringify(result) }],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (e) {
        return fail(e);
      }
    },
  );

  // --- Tool: per-workspace token/model usage --------------------------------
  server.registerTool(
    "workspace-usage",
    {
      title: "Workspace Token Usage",
      description:
        "Sum a workspace's Claude Code token usage by model and session, with a " +
        "rough USD estimate (built-in rates, overridable in ~/.werkmeister/model-pricing.yaml). On-demand.",
      inputSchema: { ...WORKSPACE_ARG },
      annotations: { readOnlyHint: true },
      outputSchema: {
        name: z.string(),
        totals: z.object({
          input: z.number(),
          output: z.number(),
          cacheCreation: z.number(),
          cacheRead: z.number(),
        }),
        estUsd: z.number().nullable(),
        activeMinutes: z.number().nullable(),
        byModel: z.array(
          z.object({
            model: z.string(),
            totals: z.object({
              input: z.number(),
              output: z.number(),
              cacheCreation: z.number(),
              cacheRead: z.number(),
            }),
            estUsd: z.number().nullable(),
          }),
        ),
        sessions: z.array(
          z.object({
            sessionId: z.string(),
            title: z.string(),
            updatedAt: z.string(),
            firstTurn: z.string().nullable(),
            lastTurn: z.string().nullable(),
            turns: z.number(),
            models: z.array(z.string()),
            totals: z.object({
              input: z.number(),
              output: z.number(),
              cacheCreation: z.number(),
              cacheRead: z.number(),
            }),
            estUsd: z.number().nullable(),
            activeMinutes: z.number().nullable(),
          }),
        ),
      },
    },
    async (args, extra): Promise<CallToolResult> => {
      try {
        const { name } = resolveWorkspace(args.workspace, headersOf(extra));
        const usage = await getWorkspaceUsage(name);
        const tot =
          usage.totals.input +
          usage.totals.output +
          usage.totals.cacheCreation +
          usage.totals.cacheRead;
        const dollars = usage.estUsd == null ? "" : ` · ~$${usage.estUsd.toFixed(2)}`;
        const models = usage.byModel.map((m) => m.model).join(", ") || "none";
        const active = usage.activeMinutes == null ? "" : ` · ${usage.activeMinutes} min active`;
        const text = `${name}: ${tot.toLocaleString()} tokens${dollars}${active} across ${usage.sessions.length} session(s) [${models}]`;
        return {
          content: [{ type: "text", text }],
          structuredContent: usage as unknown as Record<string, unknown>,
        };
      } catch (e) {
        return fail(e);
      }
    },
  );

  // --- Tool: docker container-UI link (OrbStack only) -----------------------
  server.registerTool(
    "docker-ui",
    {
      title: "Docker Container UI",
      description:
        "Report the Docker provider and its browser dashboard URL, if any (OrbStack → " +
        "https://orb.local; Docker Desktop has no browser UI, so url is null).",
      inputSchema: {},
      annotations: { readOnlyHint: true },
      outputSchema: z.object({ provider: z.string(), url: z.string().nullable() }),
    },
    async (): Promise<CallToolResult> => {
      try {
        const result = await getDockerUi();
        return {
          content: [
            {
              type: "text",
              text: `Docker: ${result.provider}${result.url ? ` — ${result.url}` : " (no browser UI)"}`,
            },
          ],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (e) {
        return fail(e);
      }
    },
  );

  // --- Tool: default k8s forwards health -------------------------------------
  // Direct health probes against each published forward port (HTTP health
  // endpoint, or TCP connect for endpoint-less forwards like mongodb).
  server.registerTool(
    "k8s-forwards-status",
    {
      title: "k8s Forwards Health",
      description:
        "Check every default k8s port-forward (from ~/.werkmeister/services.yaml): HTTP GET " +
        "on each forward's health endpoint (2xx/3xx = healthy), or a TCP connect when it has " +
        "none. Returns per-forward health plus healthy/total counts; `stopped` when the " +
        "forwarder is down and no running workspace needs the cluster (normal, not a fault).",
      inputSchema: {},
      annotations: { readOnlyHint: true },
      outputSchema: z.object({
        forwards: z.array(
          z.object({
            name: z.string(),
            port: z.number(),
            healthy: z.boolean(),
            detail: z.string().nullable(),
          }),
        ),
        healthy: z.number(),
        total: z.number(),
        stopped: z.boolean(),
      }),
    },
    async (): Promise<CallToolResult> => {
      try {
        const result = await getK8sForwardsHealth();
        const bad = result.forwards.filter((f) => !f.healthy).map((f) => `${f.name} (${f.detail})`);
        const text = result.stopped
          ? "k8s-forwards stopped — not needed by any running workspace."
          : `${result.healthy}/${result.total} k8s forwards healthy` +
            (bad.length ? ` — unhealthy: ${bad.join(", ")}` : ".");
        return {
          content: [{ type: "text", text }],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (e) {
        return fail(e);
      }
    },
  );

  // --- Tool: current kube context -------------------------------------------
  server.registerTool(
    "kube-context",
    {
      title: "Current Kube Context",
      description: "Report the active kubectl context and its environment (dev / stage / prod).",
      inputSchema: {},
      annotations: { readOnlyHint: true },
      outputSchema: z.object({
        context: z.string().nullable(),
        env: z.enum(["dev", "stage", "prod", "other"]),
      }),
    },
    async (): Promise<CallToolResult> => {
      try {
        const result = await getKubeContext();
        return {
          content: [
            { type: "text", text: `Kube context: ${result.context ?? "(none)"} [${result.env}]` },
          ],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (e) {
        return fail(e);
      }
    },
  );

  // --- Tool: switch kube context (defaults to dev) --------------------------
  server.registerTool(
    "kube-switch",
    {
      title: "Switch Kube Context",
      description:
        "Switch the active kubectl context to the dev (default), stage, or prod cluster, " +
        "matched by name pattern. The workspaces table's badge calls this to switch back to dev.",
      inputSchema: {
        env: z
          .enum(["dev", "stage", "prod"])
          .default("dev")
          .describe("Target environment (default dev)."),
      },
      annotations: { readOnlyHint: false },
      outputSchema: z.object({
        context: z.string(),
        env: z.enum(["dev", "stage", "prod", "other"]),
      }),
    },
    async (args): Promise<CallToolResult> => {
      try {
        const result = await switchKubeContext(args.env ?? "dev");
        return {
          content: [
            { type: "text", text: `Switched kube context to ${result.context} [${result.env}]` },
          ],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (e) {
        return fail(e);
      }
    },
  );

  // --- Tools: the projects in config.yaml (`werkmeister project`) -------------
  const projectRowSchema = z.object({
    name: z.string(),
    tracker: z.enum(["jira", "github"]),
    site: z.string().optional(),
    email: z.string().optional(),
    key: z.string().optional(),
    org: z.string().optional(),
    repos: z.array(z.string()).optional(),
    board: z.object({ id: z.string(), ready: z.string() }).optional(),
    knownIssues: z.string().optional(),
    default: z.boolean(),
  });
  const projectsResult = (text: string): CallToolResult => {
    const projects = loadProjects().map(projectRow);
    return { content: [{ type: "text", text }], structuredContent: { projects } };
  };
  const projectsOutput = z.object({ projects: z.array(projectRowSchema) });
  const PROJECT_NAME = {
    name: z.string().describe("The project's name, as `project-list` shows it."),
  };

  server.registerTool(
    "project-list",
    {
      title: "Projects",
      description:
        "List the projects in ~/.werkmeister/config.yaml and the organization's projects.yaml: each one's issue tracker (a Jira site, " +
        "email and key, or a GitHub org and repos), board, and which is the default.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
      outputSchema: projectsOutput,
    },
    async (): Promise<CallToolResult> => {
      try {
        const n = loadProjects().length;
        return projectsResult(n ? `${n} project(s).` : "No projects; add one with project-add.");
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "project-add",
    {
      title: "Add Project",
      description:
        "Add a project: a Jira site (jiraSite, email, optional key) or GitHub (githubOrg and/or " +
        "repos), with an optional board. Takes no token: a Jira site without one is refused, since " +
        "only the CLI asks for and checks a token (`werkmeister project add`). The first project " +
        "becomes the default; `default` moves it. A project the organization shares in its " +
        "projects.yaml needs only its name and, on Jira, the email.",
      inputSchema: {
        ...PROJECT_NAME,
        jiraSite: z.string().optional().describe("Jira: the site, e.g. acme.atlassian.net."),
        email: z
          .string()
          .optional()
          .describe("Jira: the account email; defaults to the site's other projects'."),
        key: z.string().optional().describe("Jira: the project key; leave out for the whole site."),
        githubOrg: z.string().optional().describe("GitHub: the org whose issues it holds."),
        repos: z.array(z.string()).optional().describe("GitHub: owner/repo names."),
        boardId: z.string().optional().describe("The board to read ready work from."),
        ready: z.string().optional().describe("The board column that means ready to start."),
        default: z.boolean().optional().describe("Make it the default project."),
      },
      annotations: { readOnlyHint: false },
      outputSchema: projectsOutput,
    },
    async (args): Promise<CallToolResult> => {
      try {
        const shared = isSharedProject(args.name);
        const entry = effectiveEntry(args.name, projectRaw(args, shared), sharedProjects());
        const { site: raw } = (entry as { tracker: { site?: string } }).tracker;
        const site = raw && normalizeSite(raw);
        if (site && !siteHasToken(site))
          throw new ProjectError(
            `${site} has no Jira API token; the CLI asks for one and checks it: werkmeister project add ${args.name} --jira-site ${site}`,
          );
        const email = args.email ?? (site ? siteEmail(site) : undefined);
        const own = projectRaw({ ...args, email }, shared);
        // A shared project with no email yet, which `project-default` may have given an entry.
        const partial = shared && incompleteProject(args.name);
        if (partial)
          completeProject(args.name, mergeEntry(partial, own) as Record<string, unknown>);
        else addProject(args.name, own);
        if (args.default) setDefaultProject(args.name);
        return projectsResult(`Added project ${args.name}.`);
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "project-remove",
    {
      title: "Remove Project",
      description:
        "Remove a project from config.yaml. Refused while a workspace records it (the error names " +
        "them). A Jira site's token stays in secrets.env.",
      inputSchema: PROJECT_NAME,
      annotations: { readOnlyHint: false, destructiveHint: true },
      outputSchema: projectsOutput,
    },
    async (args): Promise<CallToolResult> => {
      try {
        const reporter = collectingReporter();
        await withReporter(reporter, async () => removeProject(args.name));
        return projectsResult(`Removed project ${args.name}.\n${reporter.text()}`.trim());
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "project-default",
    {
      title: "Set Default Project",
      description: "Make a project the default: the one a workspace with no other fit uses.",
      inputSchema: PROJECT_NAME,
      annotations: { readOnlyHint: false },
      outputSchema: projectsOutput,
    },
    async (args): Promise<CallToolResult> => {
      try {
        setDefaultProject(args.name);
        return projectsResult(`${args.name} is the default project.`);
      } catch (e) {
        return fail(e);
      }
    },
  );

  registerClaudeTools(server, { fail, sessionArg: SESSION_ARG, sessionKey });

  // --- UI resource: the bundled single-file HTML form -----------------------
  registerAppResource(
    server,
    RESOURCE_URI,
    RESOURCE_URI,
    { mimeType: RESOURCE_MIME_TYPE },
    async (): Promise<ReadResourceResult> => {
      const html = readAppHtml("mcp-app.html");
      return {
        contents: [{ uri: RESOURCE_URI, mimeType: RESOURCE_MIME_TYPE, text: html }],
      };
    },
  );

  // --- UI resource: the bundled single-file workspaces table ----------------
  registerAppResource(
    server,
    RESOURCE_URI_LIST,
    RESOURCE_URI_LIST,
    { mimeType: RESOURCE_MIME_TYPE },
    async (): Promise<ReadResourceResult> => {
      const html = readAppHtml("mcp-list.html");
      return {
        contents: [{ uri: RESOURCE_URI_LIST, mimeType: RESOURCE_MIME_TYPE, text: html }],
      };
    },
  );
}
