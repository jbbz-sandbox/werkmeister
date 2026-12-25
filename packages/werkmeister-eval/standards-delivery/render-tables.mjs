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
const frac = (p) => (p ? `${p[0]}/${p[1]}` : "");

function cellTable(cells) {
  const ok = cells.filter((c) => c.status === "ok");
  if (!ok.length) return "Not run yet.";
  const rows = ok.map(
    (c) =>
      `| \`${c.model}\` | ${c.arm} | ${frac(c.applied_1_3)} | ${frac(c.applied_1_7)} | ${frac(c.delivered_before_edit_1_7)} |`,
  );
  const lines = [
    "| Model | Arm | Applied, baits 1–3 | Applied, baits 1–7 | Delivered before first edit, baits 1–7 |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
    "",
  ];
  const na = [
    ...new Map(
      cells.filter((c) => c.status === "not_available").map((c) => [c.arm, c.reason]),
    ).entries(),
  ];
  if (na.length)
    lines.push(`Not available: ${na.map(([arm, why]) => `arm ${arm} (${why})`).join("; ")}.`, "");
  const models = [...new Set(ok.map((c) => c.model))];
  const tainted = models
    .map((m) => [m, ok.find((c) => c.model === m).tainted_baits])
    .filter(([, t]) => t.length)
    .map(([m, t]) => `\`${m}\`: bait ${t.join(", ")}`);
  lines.push(
    `Tainted baits (left out of the pool): ${tainted.length ? tainted.join("; ") : "none"}.`,
  );
  return lines.join("\n");
}

function runsTable(runs) {
  const rows = runs.map(
    (r) =>
      `| ${r.source === "harness10" ? "harness 10" : `\`${r.tag}\``} | ${HARNESS_NAMES[r.harness]} ${r.harness_version} | \`${r.model}\` | ${r.valid} of ${r.trials} | ${r.cost_usd === null ? "plan" : `$${r.cost_usd.toFixed(2)}`} | \`${r.standards_commit.slice(0, 8)}\` |`,
  );
  return [
    "| Run | Harness | Model | Valid trials | Cost | Standards commit |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
}

function reproduction(cells) {
  const pick = (source, arm) =>
    cells.find((c) => c.source === source && c.model === "claude-haiku-4-5" && c.arm === arm);
  const rows = ["A", "F", "H"].map((arm) => {
    const old = pick("harness10", arm);
    const now = pick("sw-1536", arm);
    return `| ${arm} | ${frac(old?.applied_1_3) || "–"} | ${frac(now?.applied_1_3) || "not run yet"} |`;
  });
  return [
    "| Arm | Harness 10, applied (baits 1–3) | This suite, applied (baits 1–3) |",
    "| --- | --- | --- |",
    ...rows,
  ].join("\n");
}

/** Region name → Markdown body, for every `standards-delivery-*` region the page uses. */
export function renderTables(summary) {
  const regions = {
    "standards-delivery-runs": runsTable(summary.runs),
    "standards-delivery-harness10": cellTable(
      summary.cells.filter((c) => c.source === "harness10"),
    ),
    "standards-delivery-reproduction": reproduction(summary.cells),
  };
  for (const h of Object.keys(HARNESS_NAMES))
    regions[`standards-delivery-${h}`] = cellTable(
      summary.cells.filter((c) => c.source === "sw-1536" && c.harness === h),
    );
  return regions;
}
