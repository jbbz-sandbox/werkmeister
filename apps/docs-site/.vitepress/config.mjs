import { existsSync, globSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitepress";
import { ANCHORS, REDIRECTS, writeRedirects } from "../redirects.mjs";
import { repoLinks } from "../repo-links.mjs";
import { slug } from "../slug.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const REPO = "https://github.com/jbbz-sandbox/werkmeister";

/** The sidebar, and the only repo docs the site builds: they stay where they are. */
const GROUPS = [
  [
    "Start",
    [
      ["Overview", "docs/overview.md"],
      ["Quick Start", "docs/quick-start.md"],
      ["Tasks", "docs/tasks/index.md"],
      ["Create a workspace", "docs/tasks/create-workspace.md"],
      ["Run a workspace", "docs/tasks/run-workspace.md"],
      ["Close out", "docs/tasks/close-out.md"],
      ["Run several at once", "docs/tasks/several-at-once.md"],
      ["Browser tests", "docs/tasks/browser-tests.md"],
      ["Debug a service", "docs/tasks/debug-a-service.md"],
      ["Concepts", "docs/pillars/index.md"],
      ["Human-in-the-loop gates", "docs/pillars/gates.md"],
      ["Agent workflows", "docs/pillars/workflows.md"],
      ["The right setup for every task", "docs/pillars/setup.md"],
      ["SDLC management", "docs/pillars/sdlc.md"],
      ["Metrics and self-improvement loops", "docs/pillars/metrics.md"],
      ["Resource and container management", "docs/concepts.md"],
      ["Setting up a repo", "docs/repo-setup.md"],
      ["Registry fragments", "docs/registry-fragments.md"],
      ["Control surfaces", "docs/surfaces/index.md"],
      ["CLI", "docs/surfaces/cli.md"],
      ["Dashboard", "docs/surfaces/dashboard.md"],
      ["VS Code extension", "docs/surfaces/vscode.md"],
      ["Claude Code", "docs/surfaces/claude-code.md"],
      ["MCP and Claude Desktop", "docs/surfaces/mcp.md"],
      ["SDK", "docs/surfaces/sdk.md"],
      ["Workspace lifecycle", "docs/workspace-lifecycle.md"],
      ["Logging", "docs/logging.md"],
      ["ICM workflows and stages", "docs/icm-workflows.md"],
      ["Werkmeister for teams", "docs/teams.md"],
    ],
  ],
  [
    "Reference",
    [
      ["Reference", "docs/reference/index.md"],
      ["CLI reference", "docs/cli-reference.md"],
      ["Configure", "docs/configure/index.md"],
      ["Configuration", "docs/configuration.md"],
    ],
  ],
  [
    "How it works",
    [
      ["Topology", "docs/topology.md"],
      ["Architecture", "docs/werkmeister-architecture.md"],
      ["Claude Code plugin", "plugins/werkmeister/README.md"],
      ["Harnesses", "docs/harnesses.md"],
      ["Extensibility", "docs/extend/index.md"],
      ["Container manager", "docs/extend/container-manager.md"],
      ["Browser", "docs/extend/browser.md"],
    ],
  ],
  [
    "Help",
    [
      ["Troubleshooting", "docs/troubleshooting-advanced.md"],
      ["Known issues", "docs/known-issues.md"],
      ["Docker resources", "docs/docker-resource-optimization.md"],
      ["Issue trackers", "docs/issue-trackers.md"],
      ["GitHub push events", "docs/github-ingest.md"],
    ],
  ],
  [
    "Project",
    [
      ["Why Werkmeister", "docs/why.md"],
      ["Third-party software", "docs/third-party.md"],
      ["Contributing", "docs/contributing.md"],
      ["Test coverage", "docs/coverage.md"],
    ],
  ],
];
// The SDK reference: TypeDoc writes it into sdk/ (gitignored) at the start of the build.
const SDK_DIR = "apps/docs-site/sdk";
const SDK_SIDEBAR = resolve(ROOT, SDK_DIR, "typedoc-sidebar.json");
export const PAGES = [
  "apps/docs-site/index.md",
  ...globSync(`${SDK_DIR}/**/*.md`, { cwd: ROOT }),
  ...GROUPS.flatMap(([, items]) => items.map(([, f]) => f)),
];
const toGroups = () =>
  GROUPS.map(([text, items]) => ({
    text,
    items: items.map(([t, f]) => ({ text: t, link: `/${f.replace(/(index)?\.md$/, "")}` })),
  }));

// Docs outside this package would resolve `vue` from their own folder, where there is none.
const VUE = dirname(createRequire(import.meta.resolve("vitepress")).resolve("vue/package.json"));

export default defineConfig({
  title: "Werkmeister",
  description:
    "One agent per ticket, each in its own git worktree and containers. Bring your harness (Claude Code, OpenCode or Codex), any OCI container manager, and your tracker (Jira, GitHub Issues, or your own).",
  srcDir: ROOT,
  srcExclude: globSync("**/*.md", { cwd: ROOT, exclude: ["**/node_modules/**", ".git/**"] }).filter(
    (f) => !PAGES.includes(f),
  ),
  rewrites: {
    "apps/docs-site/index.md": "index.md",
    [`${SDK_DIR}/:page*`]: "sdk/:page*",
  },
  outDir: "dist",
  buildEnd: (site) =>
    writeRedirects(site.outDir, REDIRECTS, ANCHORS, (path, html) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, html);
    }),
  base: "/",
  cleanUrls: true,
  vite: {
    resolve: { alias: [{ find: /^vue(?=$|\/)/, replacement: VUE }] },
    // Extra dev-server hosts, comma-separated: the workspace service sets it for
    // its Caddy hostname. Unset keeps Vite's localhost-only default.
    server: { allowedHosts: process.env.DOCS_ALLOWED_HOSTS?.split(",") },
  },
  markdown: {
    // SW-611: one slug rule. docs:check validates #anchors with GitHub's slug(), so the site must build its ids with it.
    anchor: { slugify: slug },
    config: (md) =>
      repoLinks(md, {
        root: ROOT,
        pages: PAGES,
        repoUrl: `${REPO}/blob/main/`,
        exists: existsSync,
      }),
  },
  themeConfig: {
    search: { provider: "local" },
    nav: [...toGroups(), { text: "SDK", link: "/sdk/" }],
    socialLinks: [{ icon: "github", link: REPO }],
    sidebar: {
      "/sdk/": [
        { text: "SDK", link: "/sdk/" },
        ...(existsSync(SDK_SIDEBAR) ? JSON.parse(readFileSync(SDK_SIDEBAR, "utf8")) : []),
      ],
      // The top bar has its own SDK item; this group is for readers on a docs page (SW-726).
      "/": [...toGroups(), { text: "SDK", items: [{ text: "SDK reference", link: "/sdk/" }] }],
    },
  },
});
