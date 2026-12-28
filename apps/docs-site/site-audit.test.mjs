import assert from "node:assert/strict";
import { test } from "node:test";
import { contrast, minContrast, over, parseColor, verdict } from "./site-audit-page.js";

const BLACK = { r: 0, g: 0, b: 0, a: 1 };
const WHITE = { r: 255, g: 255, b: 255, a: 1 };

test("contrast follows WCAG, whichever colour is the ground", () => {
  assert.equal(contrast(BLACK, WHITE), 21);
  assert.equal(contrast(WHITE, BLACK), 21);
  // #767676 on white is the well-known edge of 4.5:1.
  assert.ok(contrast({ r: 118, g: 118, b: 118 }, WHITE) >= 4.5);
  assert.ok(contrast({ r: 119, g: 119, b: 119 }, WHITE) < 4.5);
});

test("a see-through colour is read over what is under it", () => {
  assert.deepEqual(over({ ...BLACK, a: 0.5 }, WHITE), { r: 127.5, g: 127.5, b: 127.5, a: 1 });
});

test("parseColor reads rgb, rgba and the form a color-mix() computes to, and refuses the rest", () => {
  assert.deepEqual(parseColor("rgb(1, 2, 3)"), { r: 1, g: 2, b: 3, a: 1 });
  assert.deepEqual(parseColor("rgba(1, 2, 3, 0.5)"), { r: 1, g: 2, b: 3, a: 0.5 });
  assert.deepEqual(parseColor("color(srgb 1 0 0 / 0.5)"), { r: 255, g: 0, b: 0, a: 0.5 });
  assert.throws(() => parseColor("oklch(0.5 0.1 20)"), /can't read the colour/);
});

test("large text needs 3:1, other text 4.5:1", () => {
  assert.equal(minContrast(24, 400), 3);
  assert.equal(minContrast(18.66, 700), 3);
  assert.equal(minContrast(18.66, 600), 4.5);
  assert.equal(minContrast(16, 700), 4.5);
});

test("an audit that checked nothing of a kind fails", () => {
  assert.deepEqual(verdict({ contrast: 5, width: 1, drawing: 2 }, []), []);
  assert.deepEqual(verdict({ contrast: 5, width: 1, drawing: 0 }, ["x"]), [
    "x",
    "drawing: nothing was checked",
  ]);
});
