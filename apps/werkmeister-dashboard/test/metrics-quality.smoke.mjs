// SW-403: the Metrics tab's Quality group renders its tiles, four trend charts and the
// least-covered table from `metrics-trends`. Renders the real MetricsTab in happy-dom over a stub bridge.
//   node test/metrics-quality.smoke.mjs
import assert from "node:assert";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Window } from "happy-dom";
import { register } from "tsx/esm/api";

const win = new Window();
for (const k of ["window", "document", "navigator", "HTMLElement", "Node"]) {
  Object.defineProperty(globalThis, k, {
    value: k === "window" ? win : win[k],
    configurable: true,
  });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

register();
// werkmeister-ui's theme.js imports tokens.css, which node can't load; serve it empty.
registerHooks({
  load: (url, ctx, next) =>
    url.endsWith(".css")
      ? { format: "module", source: "export default ''", shortCircuit: true }
      : next(url, ctx),
});
const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { MetricsTab } = await import(path.join(pkgRoot, "src/metrics-ui.tsx"));
const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");

const ZERO = { input: 0, output: 0, cacheCreation: 0, cacheRead: 0 };
const NONE = { p50Minutes: null, p90Minutes: null, count: 0 };
const cov = (lines) => ({ lines, branches: lines - 10, functions: lines + 5, tests: null });
const slice = (o) => ({
  shipped: 1,
  abandoned: 0,
  stages: {},
  slowest: [],
  leadToMerge: NONE,
  leadToRelease: NONE,
  tokens: ZERO,
  estUsd: null,
  costUnknown: 0,
  byModel: {},
  cacheReadShare: null,
  unstagedTokens: ZERO,
  perTicket: {
    tickets: 0,
    p50Tokens: null,
    p90Tokens: null,
    p50Usd: null,
    p90Usd: null,
    unpriced: 0,
  },
  costliest: [],
  abandonedSpend: { workspaces: 0, tokens: ZERO, estUsd: null, costUnknown: 0 },
  activeMinutes: 0,
  wallClockMinutes: 0,
  gate: {
    runs: 0,
    wallMinutes: 0,
    firstPassRate: null,
    passed: 0,
    workspaces: 0,
    byKind: { setup: 0, lint: 0, test: 0, release: 0, checks: 0 },
  },
  tests: {},
  flow: { working: 0, ready: 0, "pr-open": 0, "awaiting-release": 0, done: 0, abandoned: 0 },
  ci: { heads: 2, failed: 1, afterGreenGate: 2, failedAfterGreenGate: 1, escapeRate: 0.5 },
  rework: { prs: 1, totalPushes: 2, p50Pushes: 2, p90Pushes: 2 },
  postmortems: { runs: 1, problems: 3, withProblems: 1, unknown: 0 },
  coverage: { "pkg-low": cov(40), "pkg-high": cov(90) },
  escapedDefects: 2,
  ...o,
});
const row = (bucket, o = {}) => ({ bucket, ...slice(o), byVersion: { "1.0.0": slice(o) } });
const bridge = {
  callTool: async (_name, args) => ({
    range: args.range,
    bucket: args.bucket,
    from: "2026-11-09T00:00:00.000Z",
    to: "2026-11-20T12:00:00.000Z",
    rows: [
      row("2026-11-09"),
      row("2026-11-16", { coverage: { "pkg-low": cov(42), "pkg-high": cov(90) } }),
    ],
    suites: {},
    suitesByVersion: {},
  }),
};

const root = createRoot(document.body.appendChild(document.createElement("div")));
await act(async () => root.render(createElement(MetricsTab, { bridge, active: true })));
const text = (sel) => [...document.querySelectorAll(sel)].map((e) => e.textContent);

assert.ok(text("h2.group").includes("Quality"), "the Quality heading");
for (const t of [
  "CI failure after a green gate",
  "Post-mortem problems per run",
  "Coverage (main branch)",
  "Least-covered packages",
])
  assert.ok(
    text(".chart h3").some((h) => h.startsWith(t)),
    t,
  );
assert.ok(
  text(".chart h3").some((h) => h.startsWith("Rework")),
  "rework chart",
);
const tiles = text(".tile .l");
for (const t of ["CI fail after green gate", "Rework", "Coverage (lines)"])
  assert.ok(tiles.includes(t), t);
const covRows = [...document.querySelectorAll("table.cov tbody tr")];
assert.deepEqual(
  covRows.map((r) => r.querySelector("th").textContent),
  ["pkg-lowlow", "pkg-high"],
  "least covered first, the low one tagged",
);
assert.equal(covRows[0].className, "warn");
assert.equal(covRows[0].querySelectorAll("td")[3].textContent, "+2.0 pts");

// SW-1348: escaped defects, a dot per bucket.
const escaped = [...document.querySelectorAll(".chart")].find((c) =>
  c.querySelector("h3")?.textContent.startsWith("Escaped defects"),
);
assert.deepEqual(
  [...escaped.querySelectorAll("title")].map((t) => t.textContent),
  ["bugs, 2026-11-09: 2 (n 2)", "bugs, 2026-11-16: 2 (n 2)"],
);

await act(async () => root.unmount());
await win.happyDOM.close();
console.log("metrics-quality.smoke: ok");
