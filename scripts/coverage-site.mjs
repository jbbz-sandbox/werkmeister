#!/usr/bin/env node
/**
 * Lays the `coverage-html` artifact out for the docs site: every package's HTML report, an index
 * page, and badge.json, the shields.io endpoint behind the README badge.
 *
 *   node scripts/coverage-site.mjs <artifact dir> <out dir>
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { mergeTotals } from "./coverage-summary.mjs";

const [src, out] = process.argv.slice(2);
const found = ["apps", "packages"]
  .filter((group) => existsSync(join(src, group)))
  .flatMap((group) => readdirSync(join(src, group)).map((name) => `${group}/${name}`))
  .filter((path) => existsSync(join(src, path, "coverage", "coverage-summary.json")))
  .map((path) => ({
    path,
    summary: JSON.parse(readFileSync(join(src, path, "coverage", "coverage-summary.json"), "utf8")),
  }));
// mergeTotals calls nothing-to-cover 100 %, which would publish a perfect score for a broken artifact.
if (!found.length) throw new Error(`no coverage reports under ${src}`);

mkdirSync(out, { recursive: true });
for (const { path } of found)
  cpSync(join(src, path, "coverage"), join(out, path), {
    recursive: true,
    // lcov-report repeats the HTML report beside it.
    filter: (file) => !["lcov-report", "lcov.info"].includes(basename(file)),
  });

const total = mergeTotals(found.map((f) => f.summary));
const row = (name, m) =>
  `<tr><td>${name}</td><td>${m.lines}</td><td>${m.branches}</td><td>${m.functions}</td></tr>`;
const rows = found.map(({ path, summary }) =>
  row(`<a href="${path}/index.html">${path}</a>`, mergeTotals([summary])),
);
writeFileSync(
  join(out, "index.html"),
  `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>Werkmeister test coverage</title>
<style>:root { color-scheme: light dark } body { font: 16px system-ui; max-width: 45rem; margin: 2rem auto; padding: 0 1rem } td, th { padding: .3rem 1rem .3rem 0; text-align: left }</style>
<h1>Werkmeister test coverage</h1>
<table>
<thead><tr><th>Package</th><th>Lines %</th><th>Branches %</th><th>Functions %</th></tr></thead>
<tbody>
${[...rows, row("<strong>Total</strong>", total)].join("\n")}
</tbody>
</table>
</html>
`,
);
const color = total.lines >= 80 ? "brightgreen" : total.lines >= 60 ? "yellow" : "red";
writeFileSync(
  join(out, "badge.json"),
  `${JSON.stringify({ schemaVersion: 1, label: "coverage", message: `${total.lines}%`, color })}\n`,
);
