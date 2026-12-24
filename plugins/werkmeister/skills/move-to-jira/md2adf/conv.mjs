import { markdownToAdf } from "marklassian";

// Jira rejects tables inside list items (INVALID_INPUT). Split the list at that item,
// put the table(s) after it, and continue numbering in the next chunk.
const pullTables = (node) => {
  const found = [];
  if (!node.content) return found;
  node.content = node.content.filter((c) =>
    c.type === "table" ? (found.push(c), false) : (found.push(...pullTables(c)), true),
  );
  return found;
};
const hoist = (blocks) =>
  blocks.flatMap((b) => {
    if (b.type !== "bulletList" && b.type !== "orderedList") return [b];
    const out = [];
    let start = b.attrs?.order ?? 1,
      chunk = [];
    const flush = () => {
      if (chunk.length)
        out.push({
          ...b,
          ...(b.type === "orderedList" && { attrs: { order: start } }),
          content: chunk,
        });
      start += chunk.length;
      chunk = [];
    };
    for (const item of b.content) {
      const tables = pullTables(item);
      chunk.push(item);
      if (tables.length) {
        flush();
        out.push(...tables);
      }
    }
    flush();
    return out;
  });

let s = "";
process.stdin
  .on("data", (d) => (s += d))
  .on("end", () => {
    const doc = markdownToAdf(s);
    doc.content = hoist(doc.content);
    process.stdout.write(JSON.stringify(doc));
  });
