import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const carousel = readFileSync(
  join(import.meta.dirname, ".vitepress/theme/SheetCarousel.vue"),
  "utf8",
);

test("the sheet carousel never moves on its own", () => {
  assert.doesNotMatch(carousel, /setInterval|setTimeout|requestAnimationFrame|autoplay/);
});

test("the sheet carousel has tabs for G-001, A-101 and A-301 and two labelled arrows", () => {
  assert.match(carousel, /role="tablist"/);
  assert.match(carousel, /role="tab"/);
  for (const id of ["G-001", "A-101", "A-301"]) assert.match(carousel, new RegExp(`id: "${id}"`));
  assert.match(carousel, /aria-label="Previous sheet"/);
  assert.match(carousel, /aria-label="Next sheet"/);
});

test("the Architecture page opens with the carousel", () => {
  const page = readFileSync(
    join(import.meta.dirname, "../../docs/werkmeister-architecture.md"),
    "utf8",
  );
  assert.match(page, /^# Werkmeister Architecture\n\n<SheetCarousel \/>\n\n## Overview\n/);
});
