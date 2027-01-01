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
/** Each section's index page comes first; the orphan check needs it to link every page after it. */
export const GROUPS = [
  [
    "Get started",
    [
      ["Overview", "docs/overview.md"],
      ["Why Werkmeister", "docs/why.md"],
      ["Quick start", "docs/quick-start.md"],
      ["Concepts", "docs/pillars/index.md"],
      ["Human-in-the-loop gates", "docs/pillars/gates.md"],
      ["Agent workflows", "docs/pillars/workflows.md"],
      ["The right setup for every task", "docs/pillars/setup.md"],
      ["SDLC management", "docs/pillars/sdlc.md"],
      ["Metrics and self-improvement loops", "docs/pillars/metrics.md"],
      ["Resource and container management", "docs/concepts.md"],
    ],
  ],
  [
    "Use it",
    [
      ["Tasks", "docs/tasks/index.md"],
      ["Create a workspace", "docs/tasks/create-workspace.md"],
      ["Run a workspace", "docs/tasks/run-workspace.md"],
      ["Close out", "docs/tasks/close-out.md"],
      ["Run several at once", "docs/tasks/several-at-once.md"],
      ["Browser tests", "docs/tasks/browser-tests.md"],
      ["Debug a service", "docs/tasks/debug-a-service.md"],
      ["Workspace lifecycle", "docs/workspace-lifecycle.md"],
      ["Guardrails", "docs/guardrails.md"],
      ["ICM workflows and stages", "docs/icm-workflows.md"],
      ["Teams", "docs/teams.md"],
      ["Logging", "docs/logging.md"],
    ],
  ],
  [
    "Control surfaces",
    [
      ["Overview", "docs/surfaces/index.md"],
      ["CLI", "docs/surfaces/cli.md"],
      ["Dashboard", "docs/surfaces/dashboard.md"],
      ["VS Code extension", "docs/surfaces/vscode.md"],
      ["Claude Code", "docs/surfaces/claude-code.md"],
      ["MCP and Claude Desktop", "docs/surfaces/mcp.md"],
      ["SDK", "docs/surfaces/sdk.md"],
    ],
  ],
  [
    "Configure",
    [
      ["Configure", "docs/configure/index.md"],
      ["Configuration", "docs/configuration.md"],
      ["Add a repo and a project", "docs/onboarding.md"],
      ["Setting up a repo", "docs/repo-setup.md"],
      ["Registry fragments", "docs/registry-fragments.md"],
      ["Issue trackers", "docs/issue-trackers.md"],
      ["GitHub push events", "docs/github-ingest.md"],
    ],
  ],
  [
    "Extend",
    [
      ["Extensibility", "docs/extend/index.md"],
      ["Harnesses", "docs/harnesses.md"],
      ["Context engineering for code standards", "docs/context-engineering-for-code-standards.md"],
      ["Adding a harness", "docs/extend/adding-a-harness.md"],
      ["Container manager", "docs/extend/container-manager.md"],
      ["Browser", "docs/extend/browser.md"],
    ],
  ],
  [
    "Reference",
    [
      ["Reference", "docs/reference/index.md"],
      ["CLI reference", "docs/cli-reference.md"],
      ["Agent evals", "docs/agent-evals.md"],
      ["Topology", "docs/topology.md"],
      ["Architecture", "docs/werkmeister-architecture.md"],
      ["Troubleshooting", "docs/troubleshooting-advanced.md"],
      ["Known issues", "docs/known-issues.md"],
      ["Third-party software", "docs/third-party.md"],
    ],
  ],
];
/** Site pages left out of the nav: the pages that link them are their way in. */
const OFF_NAV = ["docs/docker-resource-optimization.md", "plugins/werkmeister/README.md"];
// The SDK reference: TypeDoc writes it into sdk/ (gitignored) at the start of the build.
const SDK_DIR = "apps/docs-site/sdk";
const SDK_SIDEBAR = resolve(ROOT, SDK_DIR, "typedoc-sidebar.json");
export const PAGES = [
  "apps/docs-site/index.md",
  ...globSync(`${SDK_DIR}/**/*.md`, { cwd: ROOT }),
  ...GROUPS.flatMap(([, items]) => items.map(([, f]) => f)),
  ...OFF_NAV,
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
    "Autonomous where it can be, human where it must be. One agent per ticket, each in its own git worktree and containers. Bring your harness (Claude Code, OpenCode or Codex), any OCI container manager, and your tracker (Jira, GitHub Issues, or your own).",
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
    resolve: {
      alias: [
        { find: /^vue(?=$|\/)/, replacement: VUE },
        // The guide labels the toggle with the current mode; VitePress's own switch is icons only.
        {
          find: /^.*\/VPSwitchAppearance\.vue$/,
          replacement: fileURLToPath(new URL("./theme/ModeToggle.vue", import.meta.url)),
        },
      ],
    },
    // Extra dev-server hosts, comma-separated: the workspace service sets it for
    // its Caddy hostname. Unset keeps Vite's localhost-only default.
    server: {
      allowedHosts: process.env.DOCS_ALLOWED_HOSTS?.split(","),
      // The root is the whole repo: a build beside it would reload every page it writes, and OOM the two (SW-1565).
      watch: { ignored: ["**/dist/**", "**/coverage/**", "**/apps/docs-site/sdk/**"] },
    },
  },
  markdown: {
    // The default github themes miss 4.5:1 on the theme's code ground (comments 3.7:1 by day): SW-1500.
    theme: { light: "github-light-high-contrast", dark: "github-dark-high-contrast" },
    // Its day comment grey is still 4.46:1 on the page ground: give it the muted text token (approved in chat 2026-12-19).
    codeTransformers: [
      {
        postprocess: (html) =>
          html.replaceAll("--shiki-light:#66707B", "--shiki-light:var(--vp-c-text-2)"),
      },
    ],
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
    darkModeSwitchTitle: "Switch to Night shift",
    lightModeSwitchTitle: "Switch to Site by day",
    nav: toGroups(),
    // The default theme draws the footer only on pages without a sidebar: the home page.
    footer: {
      message: `<a href="${REPO}/blob/main/docs/contributing.md">Contributing</a> · <a href="/docs/third-party">Third-party software</a>`,
    },
    socialLinks: [{ icon: "github", link: REPO }],
    sidebar: {
      "/sdk/": [
        { text: "SDK", link: "/sdk/" },
        ...(existsSync(SDK_SIDEBAR) ? JSON.parse(readFileSync(SDK_SIDEBAR, "utf8")) : []),
      ],
      // The SDK surface page links the reference too; this group is for readers on any docs page (SW-726).
      "/": [...toGroups(), { text: "SDK", items: [{ text: "SDK reference", link: "/sdk/" }] }],
    },
  },
});
