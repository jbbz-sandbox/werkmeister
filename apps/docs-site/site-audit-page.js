// The browser half of site-audit.mjs, inlined into dist/site-audit.html (SW-1511). It shares the site's origin so it
// can read the pages it loads in iframes. The exports are for site-audit.test.mjs.
const PAGES = [
  "index.html",
  "docs/why.html",
  "docs/werkmeister-architecture.html",
  "docs/quick-start.html",
  "docs/tasks/create-workspace.html",
  "docs/icm-workflows.html",
  "docs/pillars/gates.html",
  "docs/extend/browser.html",
  "sdk/index.html",
];
const MODES = ["light", "dark"];
const WIDTHS = [320, 375, 768, 880, 960, 1280, 1440];
const MIN_DRAWING_PX = 11;

export function parseColor(css) {
  const n = (css.match(/-?[\d.]+(e-?\d+)?/g) ?? []).map(Number);
  const [r, g, b, a = 1] = n;
  if (/^rgba?\(/.test(css)) return { r, g, b, a };
  // How Chrome reports a color-mix(): channels run 0 to 1.
  if (css.startsWith("color(srgb ")) return { r: r * 255, g: g * 255, b: b * 255, a };
  throw new Error(`can't read the colour ${css}`);
}

export const over = (top, under) => ({
  r: top.r * top.a + under.r * (1 - top.a),
  g: top.g * top.a + under.g * (1 - top.a),
  b: top.b * top.a + under.b * (1 - top.a),
  a: 1,
});

const luminance = ({ r, g, b }) =>
  [r, g, b]
    .map((v) => v / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);

export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** WCAG AA: 3:1 for large text (24px, or 18.66px bold), else 4.5:1. */
export const minContrast = (px, weight) => (px >= 24 || (px >= 18.66 && weight >= 700) ? 3 : 4.5);

/** A kind of check that never ran is a failure: an empty page must not pass. */
export function verdict(checks, failures) {
  const unrun = Object.keys(checks).filter((kind) => checks[kind] === 0);
  return [...failures, ...unrun.map((kind) => `${kind}: nothing was checked`)];
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// shortcut: a background image isn't sampled, only colours; sample pixels if text is ever set on a gradient.
function backgroundOf(el, win) {
  const layers = [];
  for (let e = el; e; e = e.parentElement) {
    const c = parseColor(win.getComputedStyle(e).backgroundColor);
    layers.push(c);
    if (c.a === 1) break;
  }
  // Nothing opaque behind the text: the browser's canvas is white.
  return layers.reduceRight((under, top) => over(top, under), { r: 255, g: 255, b: 255, a: 1 });
}

function* visibleText(doc) {
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement;
    if (!node.textContent.trim() || /^(SCRIPT|STYLE|TITLE|DESC)$/i.test(el.tagName)) continue;
    if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
    if (el.getClientRects().length) yield [el, node.textContent.trim().slice(0, 40)];
  }
}

function checkFrame(frame, where, checks, report) {
  const win = frame.contentWindow;
  const root = frame.contentDocument.documentElement;
  checks.width++;
  if (root.scrollWidth !== root.clientWidth)
    report(`width: ${where}: scrolls sideways, ${root.scrollWidth}px in ${root.clientWidth}px`);
  // The nav is fixed from 960px, and a fixed element past the edge never shows in scrollWidth.
  for (const el of root.querySelectorAll(".VPNav :is(a, button)"))
    if (
      el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
      el.getBoundingClientRect().right > root.clientWidth + 0.5
    )
      report(`width: ${where}: the nav's "${el.ariaLabel ?? el.textContent.trim()}" is cut off`);
  for (const [el, text] of visibleText(frame.contentDocument)) {
    const style = win.getComputedStyle(el);
    const px = Number.parseFloat(style.fontSize);
    if (el.closest("svg")) {
      checks.drawing++;
      const { a, b } = el.getScreenCTM();
      // hypot: a stamp's text is rotated, so `a` alone is less than its scale.
      const shown = px * Math.hypot(a, b);
      // Rounding: 11px drawn through a scale comes out as 10.99.
      if (shown < MIN_DRAWING_PX - 0.05)
        report(`drawing: ${where}: "${text}" shows at ${shown.toFixed(1)}px`);
      continue;
    }
    checks.contrast++;
    const under = backgroundOf(el, win);
    const ratio = contrast(over(parseColor(style.color), under), under);
    if (ratio < minContrast(px, Number(style.fontWeight)))
      report(`contrast: ${where}: "${text}" ${ratio.toFixed(2)}:1, ${style.color}`);
  }
}

async function auditPage(page, mode, checks, report) {
  localStorage.setItem("vitepress-theme-appearance", mode);
  const frame = document.createElement("iframe");
  frame.style.cssText = `border: 0; width: ${WIDTHS.at(-1)}px; height: 900px`;
  frame.src = page;
  document.body.append(frame);
  await new Promise((done) => {
    frame.onload = done;
  });
  await sleep(1000);
  const doc = frame.contentDocument;
  // A desktop scrollbar takes 15px, so a 320px frame would test a 305px page. Phones overlay theirs.
  doc.documentElement.style.scrollbarWidth = "none";
  const content = doc.querySelector("#VPContent");
  if (!content || content.querySelector(".NotFound")) {
    report(`page: ${page}: not found`);
  } else if (doc.documentElement.classList.contains("dark") !== (mode === "dark")) {
    report(`page: ${page}: didn't switch to ${mode}`);
  } else {
    // Each tab and toggle shows text the others hide.
    for (const button of [
      null,
      ...content.querySelectorAll("[role=tab][aria-selected=false], [aria-pressed=false]"),
    ]) {
      button?.click();
      for (const width of WIDTHS) {
        frame.style.width = `${width}px`;
        // Long enough for the theme's colour transitions to end.
        await sleep(300);
        const at = button ? `, "${button.textContent.trim().replace(/\s+/g, " ")}"` : "";
        checkFrame(frame, `${page} ${mode} ${width}px${at}`, checks, report);
      }
    }
  }
  frame.remove();
}

async function run() {
  const checks = { contrast: 0, width: 0, drawing: 0 };
  const failures = new Set();
  const report = (line) => failures.add(line);
  for (const mode of MODES)
    for (const page of PAGES)
      await auditPage(page, mode, checks, report).catch((e) => report(`page: ${page}: ${e}`));
  const lines = verdict(checks, [...failures]);
  const counts = Object.entries(checks).map(([kind, n]) => `${n} ${kind}`);
  document.title = lines.length ? "FAIL" : "PASS";
  document.querySelector("pre").textContent = [
    `site-audit ${document.title}: ${lines.length} failure(s) in ${counts.join(", ")} checks`,
    ...lines,
  ].join("\n");
}

if (typeof document !== "undefined") run();
