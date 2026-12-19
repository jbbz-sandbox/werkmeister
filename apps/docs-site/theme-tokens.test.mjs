import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const THEME = join(import.meta.dirname, "../../docs/design/site-theme");
const json = JSON.parse(readFileSync(join(THEME, "tokens.json"), "utf8"));
const css = readFileSync(join(THEME, "tokens.css"), "utf8");

// shortcut: one regex per declaration reads tokens.css, which is ours and flat; use a CSS parser if it ever nests.
const block = (selector) => {
  const body = css.match(new RegExp(`^${selector.replace(".", "\\.")} \\{([^}]*)\\}`, "m"))[1];
  return Object.fromEntries(
    [...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, k, v]) => [k, v.trim()]),
  );
};
// `.dark` sits on <html> beside :root, so night inherits every day token it doesn't restate (the fonts).
const MODES = { day: block(":root"), night: { ...block(":root"), ...block(".dark") } };

test("tokens.json and tokens.css hold the same values in each mode", () => {
  for (const [mode, tokens] of Object.entries(json.modes)) {
    assert.deepEqual(MODES[mode], tokens, mode);
  }
});

/** WCAG 2.x contrast ratio of two #rrggbb colours. */
const contrast = (a, b) => {
  const lum = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const lin = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

test("the contrast helper matches WCAG's reference values", () => {
  assert.equal(contrast("#000000", "#ffffff"), 21);
  assert.equal(contrast("#777777", "#777777"), 1);
});

// [text token, the surfaces it sits on, the minimum ratio]: body and small text 4.5, control borders 3 (guide § Color).
const PAIRS = [
  ...["--vp-c-text-1", "--vp-c-text-2", "--vp-c-brand-1"].map((t) => [
    t,
    ["--vp-c-bg", "--vp-c-bg-alt", "--vp-c-bg-soft"],
    4.5,
  ]),
  ["--w9r-hot", ["--vp-c-bg", "--vp-c-bg-alt"], 4.5],
  ["--w9r-button-ink", ["--w9r-button-bg", "--w9r-button-bg-hover"], 4.5],
  ["--w9r-ink", ["--w9r-sheet", "--w9r-sheet-panel"], 4.5],
  ["--w9r-ink-muted", ["--w9r-sheet", "--w9r-sheet-panel"], 4.5],
  ["--vp-c-bg", ["--vp-c-text-1"], 4.5],
  ["--vp-c-border", ["--vp-c-bg", "--vp-c-bg-alt"], 3],
];

test("every text token passes its contrast minimum on every surface it sits on, day and night", () => {
  const failures = [];
  for (const [mode, tokens] of Object.entries(MODES)) {
    for (const [text, grounds, min] of PAIRS) {
      for (const ground of grounds) {
        const ratio = contrast(tokens[text], tokens[ground]);
        if (ratio < min)
          failures.push(`${mode}: ${text} on ${ground} is ${ratio.toFixed(2)}:1, under ${min}:1`);
      }
    }
  }
  assert.deepEqual(failures, []);
});
