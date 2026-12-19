import { posix } from "node:path";

// shortcut: a regex over [text](href), not markdown-it tokens; reference-style links ([x][id]) aren't followed, the docs use none.
const LINK = /\[[^\]]*\]\(<?([^)\s>]+)>?[^)]*\)/g;

/** Repo-relative `.md` targets of the links in a page's own content: no fences, comments or inline code. */
export function contentLinks(markdown, fromRel) {
  const prose = markdown
    .replace(/^\s*(```|~~~)[^\n]*\n[\s\S]*?^\s*\1[^\n]*$/gm, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/`[^`\n]*`/g, "");
  const out = [];
  for (const [, href] of prose.matchAll(LINK)) {
    if (/^([a-z][a-z\d+.-]*:|#|\/sdk\/)/i.test(href)) continue;
    const path = href.split("#")[0];
    const target = path.startsWith("/")
      ? route(path)
      : posix.normalize(posix.join(posix.dirname(fromRel), path));
    if (target.endsWith(".md") && !out.includes(target)) out.push(target);
  }
  return out;
}

/** A site route to its source file: `/` is the landing page, `/docs/x/` a folder's index. */
export function route(path) {
  if (path === "/") return "apps/docs-site/index.md";
  const rel = path.slice(1);
  return rel.endsWith("/") ? `${rel}index.md` : rel.endsWith(".md") ? rel : `${rel}.md`;
}

/** The pages a reader can't reach from `start` by following content links, sorted. */
export function unreachable(pages, start, read) {
  const seen = new Set([start]);
  for (const queue = [start]; queue.length; ) {
    const page = queue.shift();
    for (const target of contentLinks(read(page), page))
      if (pages.includes(target) && !seen.has(target)) {
        seen.add(target);
        queue.push(target);
      }
  }
  return pages.filter((p) => !seen.has(p)).sort();
}
