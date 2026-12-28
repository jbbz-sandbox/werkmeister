/**
 * Writes dist/site-audit.html, a page that checks the built site in a browser: text contrast, sideways scrolling and
 * drawing text size, in both themes (SW-1511). Build first; a build empties dist/, so the page never deploys.
 * How to open it: docs-site's `validate:` in .werkmeister/services.yaml.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DIST = join(import.meta.dirname, "dist");
if (!existsSync(join(DIST, "index.html"))) {
  console.error("no built site in apps/docs-site/dist: run the docs-site build first");
  process.exit(1);
}
const script = readFileSync(join(import.meta.dirname, "site-audit-page.js"), "utf8");
writeFileSync(
  join(DIST, "site-audit.html"),
  `<!doctype html><meta charset="utf-8"><title>RUNNING</title><pre>running, a minute or two…</pre>
<script type="module">
${script}</script>
`,
);
console.log("wrote apps/docs-site/dist/site-audit.html: serve dist/ and open it in Chrome");
