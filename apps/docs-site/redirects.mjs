import { join } from "node:path";

const BLOB = "https://github.com/jbbz-sandbox/werkmeister/blob/main";

/** Old route → new route or URL. GitHub Pages has no server redirects, so each gets a stub page. */
export const REDIRECTS = {
  "/docs/uis": "/docs/surfaces/",
  "/docs/users-guide": "/docs/tasks/",
  "/docs/contributing": `${BLOB}/docs/contributing.md`,
  "/docs/coverage": `${BLOB}/docs/coverage.md`,
};

/** For a split page: old section anchor → the page that section became. */
export const ANCHORS = {
  "/docs/uis": {
    "workspaces-dashboard": "/docs/surfaces/dashboard",
    "claude-code-workspaces-pane": "/docs/surfaces/claude-code",
    "vs-code-extension": "/docs/surfaces/vscode",
    "mcp-app-uis-in-claude-desktop": "/docs/surfaces/mcp",
    "retaking-the-screenshots": `${BLOB}/docs/contributing.md#docs-screenshots`,
  },
};

const attr = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** A stub page that sends the reader on; the script keeps or maps `#hash`, which a meta refresh drops. */
export function redirectHtml(to, anchors = {}) {
  const script = `var a=${JSON.stringify(anchors).replace(/</g, "\\u003c")},h=location.hash.slice(1);location.replace(a[h]||${JSON.stringify(to)}+location.hash);`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Moved</title>
<link rel="canonical" href="${attr(to)}">
<script>${script}</script>
<meta http-equiv="refresh" content="0; url=${attr(to)}">
</head>
<body><p>This page moved: <a href="${attr(to)}">${attr(to)}</a>.</p></body>
</html>
`;
}

/** Writes `${outDir}${from}.html` for each redirect. */
export function writeRedirects(outDir, redirects, anchors, write) {
  for (const [from, to] of Object.entries(redirects))
    write(join(outDir, `${from}.html`), redirectHtml(to, anchors[from]));
}
