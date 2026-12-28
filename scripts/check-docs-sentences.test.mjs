import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_SENTENCE_WORDS, sentenceLines } from "./check-docs-sentences.mjs";

const words = (n) => Array(n).fill("word").join(" ");

test("sentenceLines names the page, the line and the length of a sentence over the limit", () => {
  const text = ["# Title", "", `Short one. ${words(MAX_SENTENCE_WORDS + 1)}.`].join("\n");
  const [problem, ...rest] = sentenceLines("docs/x.md", text);
  assert.match(problem, /^docs\/x\.md:3: sentence of 41 words \(limit 40,/);
  assert.deepEqual(rest, []);
});

test("sentenceLines passes a sentence at the limit, and two short ones on one line", () => {
  const half = words(MAX_SENTENCE_WORDS / 2 + 1);
  for (const line of [
    `${words(MAX_SENTENCE_WORDS)}.`,
    `${half}. ${half}.`,
    `**${half}.** ${half}.`,
    `(${half}.) ${half}.`,
  ])
    assert.deepEqual(sentenceLines("docs/x.md", line), [], line);
});

test("sentenceLines counts a code span or a link as one word", () => {
  const rest = words(MAX_SENTENCE_WORDS - 1);
  for (const one of ["`a b c d e`", "[a b c d e](x.md)", "[`a` b c](x.md)"])
    assert.deepEqual(sentenceLines("docs/x.md", `${one} ${rest}.`), [], one);
  assert.equal(sentenceLines("docs/x.md", `\`a b\` ${rest} more.`).length, 1);
});

test("sentenceLines skips a fence, a table row and a line that carries the ignore comment", () => {
  const long = `${words(MAX_SENTENCE_WORDS + 1)}.`;
  const text = ["```", long, "```", `| ${long} |`, `${long} <!-- docs-check: ignore -->`].join(
    "\n",
  );
  assert.deepEqual(sentenceLines("docs/x.md", text), []);
});
