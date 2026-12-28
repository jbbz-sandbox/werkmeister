export const MAX_SENTENCE_WORDS = 40;

/** A sentence over the limit on one line of a published page (SW-1506). A code span or a link counts as one word. */
export function sentenceLines(rel, text) {
  let fenced = false;
  return text.split("\n").flatMap((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      return [];
    }
    // A table cell isn't a paragraph.
    if (fenced || line.includes("docs-check: ignore") || /^\s*\|/.test(line)) return [];
    const prose = line.replace(/`[^`]*`/g, "x").replace(/\[[^\]]*\]\([^)]*\)/g, "x");
    return prose.split(/(?<=[.!?][)"*_]*)\s+/).flatMap((sentence) => {
      const words = sentence.split(/\s+/).filter((w) => /\w/.test(w)).length;
      return words > MAX_SENTENCE_WORDS
        ? [
            `${rel}:${i + 1}: sentence of ${words} words (limit ${MAX_SENTENCE_WORDS}, see docs/docs-style.md): ${sentence.slice(0, 80)}`,
          ]
        : [];
    });
  });
}
