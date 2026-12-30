/**
 * The docs page's generated tables, from `results/summary.json` (written by `standards report`).
 * Plain JS with no build step: `scripts/gen-docs.mjs` and `docs:check` import it in the lint row,
 * where only the CLI has been built.
 */

const HARNESS_NAMES = {
  claude: "Claude Code",
  codex: "Codex CLI",
  grok: "Grok Build",
  opencode: "OpenCode",
};
const TASKS = [1, 2, 3, 4, 5, 6, 7];
const frac = (p) => (p ? `${p[0]}/${p[1]}` : "–");
const row = (cols) => `| ${cols.join(" | ")} |`;
const table = (head, rows) => [row(head), row(head.map(() => "---")), ...rows.map(row)];
const num = (x) => x.toFixed(2).replace("-", "−");
const signed = (x) => (x > 0 ? `+${num(x)}` : num(x));

function interval(i) {
  if (!i) return "–";
  if (i.low === null) return `${signed(i.mean)} (no spread)`;
  return `${signed(i.mean)} (${num(i.low)} to ${num(i.high)})`;
}

function cellTable(cells) {
  const ok = cells.filter((c) => c.status === "ok");
  if (!ok.length) return "Not run yet.";
  const lines = [
    ...table(
      [
        "Model",
        "Arm",
        ...TASKS.map((t) => `Task ${t}`),
        "All",
        "Stopped to ask",
        "Undecided",
        "Delivered before first edit",
        "Minus control (95% interval)",
      ],
      ok.map((c) => [
        `\`${c.model}\``,
        c.arm,
        ...TASKS.map((t) => frac(c.baits[t]) + (c.tainted_baits.includes(t) ? "\\*" : "")),
        frac(c.applied),
        c.stopped,
        c.undecided,
        frac(c.delivered_before_edit),
        interval(c.vs_control),
      ]),
    ),
    "",
  ];
  const na = [
    ...new Map(
      cells.filter((c) => c.status === "not_available").map((c) => [c.arm, c.reason]),
    ).entries(),
  ];
  if (na.length)
    lines.push(`Not available: ${na.map(([arm, why]) => `arm ${arm} (${why})`).join("; ")}.`, "");
  const tainted = [...new Set(ok.map((c) => c.model))]
    .map((m) => [m, ok.find((c) => c.model === m).tainted_baits])
    .filter(([, t]) => t.length)
    .map(([m, t]) => `\`${m}\`: ${t.join(", ")}`);
  lines.push(
    `Tasks marked \\* and left out of the columns after them: ${tainted.length ? tainted.join("; ") : "none"}.`,
  );
  return lines.join("\n");
}

const runName = (r) => (r.source === "harness10" ? "harness 10" : "this suite");

function comparisonTable(comparisons) {
  if (!comparisons.length) return "Not run yet.";
  return table(
    [
      "Tasks",
      "Runs",
      "Model",
      "Arms",
      ...TASKS.map((t) => `Task ${t}`),
      "Mean difference (95% interval)",
    ],
    [...comparisons]
      .sort((a, b) => a.kind.localeCompare(b.kind))
      .map((c) => [
        c.kind,
        runName(c),
        `\`${c.model}\``,
        c.arms.join(" − "),
        ...TASKS.map((t) => (t in c.diffs ? signed(c.diffs[t]) : "–")),
        interval(c.interval),
      ]),
  ).join("\n");
}

function runsTable(runs) {
  return table(
    ["Run", "Tasks", "Harness", "Model", "Valid trials", "Cost", "Standards commit"],
    runs.map((r) => [
      r.source === "harness10" ? "harness 10" : `\`${r.tag}\``,
      r.kind,
      `${HARNESS_NAMES[r.harness]} ${r.harness_version}`,
      `\`${r.model}\``,
      `${r.valid} of ${r.trials}`,
      r.cost_usd === null ? "plan" : `$${r.cost_usd.toFixed(2)}`,
      `\`${r.standards_commit.slice(0, 8)}\``,
    ]),
  ).join("\n");
}

/** Applied counts over tasks 1–3, the ones harness 10's first tables used. */
function reproduction(cells) {
  const firstThree = (source, arm) => {
    const cell = cells.find(
      (c) =>
        c.source === source &&
        c.model === "claude-haiku-4-5" &&
        c.kind === "conflict" &&
        c.arm === arm,
    );
    if (!cell) return undefined;
    const pairs = [1, 2, 3].map((t) => cell.baits[t] ?? [0, 0]);
    return [0, 1].map((i) => pairs.reduce((sum, p) => sum + p[i], 0));
  };
  return table(
    ["Arm", "Harness 10, applied (tasks 1–3)", "This suite, applied (tasks 1–3)"],
    ["A", "F", "H"].map((arm) => {
      const now = firstThree("sw-1536", arm);
      return [arm, frac(firstThree("harness10", arm)), now ? frac(now) : "not run yet"];
    }),
  ).join("\n");
}

/** Region name → Markdown body, for every `standards-delivery-*` region the page uses. */
export function renderTables(summary) {
  const cells = (source, harness, kind) =>
    cellTable(
      summary.cells.filter((c) => c.source === source && c.harness === harness && c.kind === kind),
    );
  const regions = {
    "standards-delivery-runs": runsTable(summary.runs),
    "standards-delivery-harness10": cells("harness10", "claude", "conflict"),
    "standards-delivery-reproduction": reproduction(summary.cells),
    "standards-delivery-claude-plain": cells("sw-1536", "claude", "plain"),
    "standards-delivery-gate-icm": comparisonTable(summary.comparisons),
  };
  for (const h of Object.keys(HARNESS_NAMES))
    regions[`standards-delivery-${h}`] = cells("sw-1536", h, "conflict");
  return regions;
}
