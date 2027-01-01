/** The text `eval compare` prints: what differs between two results files. */
import { type EvalResults, isScored, type TaskResult } from "./results.js";

type Unit = "count" | "tokens" | "usd" | "min";

interface Metric {
  label: string;
  unit: Unit;
  /** null: this run has no figure for it. */
  of: (t: TaskResult) => number | null;
}

const total = (u: { input: number; output: number; cacheCreation: number; cacheRead: number }) =>
  u.input + u.output + u.cacheCreation + u.cacheRead;

const METRICS: Metric[] = [
  {
    label: "hidden tests failed",
    unit: "count",
    of: (t) => t.success?.hiddenTests.failed ?? null,
  },
  {
    label: "denies",
    unit: "count",
    of: (t) => t.run && t.run.denies.permission + t.run.denies.hook,
  },
  { label: "stops for a person", unit: "count", of: (t) => t.run?.stops.asked ?? null },
  {
    label: "tool calls",
    unit: "count",
    of: (t) => t.run && Object.values(t.run.toolCalls).reduce((a, b) => a + b, 0),
  },
  {
    label: "tokens",
    unit: "tokens",
    of: (t) => t.run && total(t.run.tokens) + total(t.run.subagentTokens),
  },
  { label: "cost", unit: "usd", of: (t) => t.run?.costUsd ?? null },
  { label: "wall time", unit: "min", of: (t) => t.run && t.run.wallMs / 60_000 },
  { label: "context peak", unit: "tokens", of: (t) => t.context?.peakTokens ?? null },
];

const SHOW: Record<Unit, (n: number) => string> = {
  count: (n) => String(Number(n.toFixed(1))),
  tokens: (n) => `${(n / 1000).toFixed(1)}k`,
  usd: (n) => `$${n.toFixed(2)}`,
  min: (n) => `${n.toFixed(1)} min`,
};

const present = (n: number | null): n is number => n !== null;

const sumOf = (ns: number[]): number => ns.reduce((a, b) => a + b, 0);

/** null when any figure is missing: leaving a run out would read as a saving. */
const mean = (ns: (number | null)[]): number | null =>
  ns.length && ns.every(present) ? sumOf(ns) / ns.length : null;

function delta(a: number | null, b: number | null, unit: Unit): string {
  const show = (n: number | null) => (n === null ? "-" : SHOW[unit](n));
  if (a === null || b === null) return `${show(a)} → ${show(b)}`;
  const change = b - a;
  const sign = change < 0 ? "-" : "+";
  const percent = a === 0 ? "" : `, ${sign}${Math.abs((change / a) * 100).toFixed(0)}%`;
  const text = change === 0 ? "same" : `${sign}${SHOW[unit](Math.abs(change))}${percent}`;
  return `${show(a)} → ${show(b)} (${text})`;
}

function share(runs: TaskResult[], ok: (t: TaskResult) => boolean): string {
  return `${runs.filter(ok).length}/${runs.length}`;
}

/** Rows padded so the columns line up. */
function table(rows: [label: string, text: string][]): string[] {
  const width = Math.max(...rows.map(([label]) => label.length));
  return rows.map(([label, text]) => `  ${label.padEnd(width)}  ${text}`);
}

/** *sum* adds each task's mean, for the total; one task has a single mean. */
function metricRows(a: TaskResult[][], b: TaskResult[][]): [string, string][] {
  const shares = (ok: (t: TaskResult) => boolean) =>
    `${share(a.flat(), ok)} → ${share(b.flat(), ok)}`;
  const sum = (groups: TaskResult[][], of: Metric["of"]) => {
    const means = groups.map((runs) => mean(runs.map(of)));
    return means.length && means.every(present) ? sumOf(means) : null;
  };
  return [
    ["passed", shares((t) => t.success?.passed === true)],
    ["gate passed", shares((t) => t.run?.gate?.passed === true)],
    ...METRICS.map(({ label, unit, of }): [string, string] => [
      label,
      delta(sum(a, of), sum(b, of), unit),
    ]),
  ];
}

function header(a: EvalResults, b: EvalResults): string[] {
  const commit = (r: EvalResults) =>
    `${r.werkmeister.version} ${r.werkmeister.commit.slice(0, 8)}${r.werkmeister.dirty ? " (uncommitted changes)" : ""}`;
  // A file from before the hash was recorded: then only the commits can be compared.
  const noHash = [a, b].some((r) => r.standardsCommit && !r.standardsHash);
  const standards = (r: EvalResults) =>
    [
      r.standardsCommit?.slice(0, 8),
      !noHash && r.standardsHash && `files ${r.standardsHash.slice(0, 8)}`,
    ]
      .filter(Boolean)
      .join(", ") || "none";
  const unknown = [
    a.werkmeister.dirty &&
      commit(a) === commit(b) &&
      "both runs had uncommitted changes to werkmeister, which can differ unseen",
    noHash &&
      "a file is too old to show uncommitted edits to the standards, which can differ unseen",
  ].filter((w) => w !== false);
  const settings: [string, (r: EvalResults) => string][] = [
    ["suite", (r) => r.suite],
    ["werkmeister", commit],
    ["standards", standards],
    ["harness", (r) => `${r.harness} ${r.harnessVersion}`],
    ["model", (r) => r.model],
    ["context strategy", (r) => r.contextStrategy],
    ["new session at", (r) => r.newSessionAt.join(",") || "none"],
    ["task budget", (r) => `$${r.taskUsd}`],
    ["time limit", (r) => `${r.timeoutMin} min`],
  ];
  const differ = settings.filter(([, of]) => of(a) !== of(b));
  const lines = [
    `a: ${a.suite} ${a.startedAt}, ${a.model}`,
    `b: ${b.suite} ${b.startedAt}, ${b.model}`,
    "",
    ...(differ.length
      ? [
          "Settings that differ",
          ...table(differ.map(([label, of]) => [label, `${of(a)} → ${of(b)}`])),
        ]
      : []),
  ];
  lines.push(...unknown.map((w) => `Warning: ${w}.`));
  if (!differ.length)
    lines.push(
      unknown.length
        ? "Warning: no other setting differs."
        : "Warning: no setting differs, so the changes below are chance or outside causes.",
    );
  if (differ.length > 1)
    lines.push(
      `Warning: ${differ.length} settings differ, so no change below can be put down to one of them.`,
    );
  return lines;
}

const VERDICTS = ["applied", "violated", "undecided", "not-applicable"];

function standardsTable(a: TaskResult[], b: TaskResult[]): string[] {
  const verdicts = (runs: TaskResult[], id?: string) =>
    runs
      .flatMap((t) => t.standards ?? [])
      .filter((s) => id === undefined || s.case === id)
      .map((s) => s.verdict);
  const ids = [
    ...new Set([...a, ...b].flatMap((t) => (t.standards ?? []).map((s) => s.case))),
  ].sort();
  if (!ids.length) return ["Standards followed", "  no case was checked in either run"];
  const row = (label: string, id?: string): [string, string] => {
    const [va, vb] = [verdicts(a, id), verdicts(b, id)];
    const counts = VERDICTS.map((v): [string, number, number] => [
      v,
      va.filter((x) => x === v).length,
      vb.filter((x) => x === v).length,
    ]);
    return [
      label,
      counts
        .filter(([, x, y]) => x || y)
        .map(([v, x, y]) => `${v} ${x} → ${y}`)
        .join(", "),
    ];
  };
  return [
    "Standards followed (never part of passed)",
    ...table([...ids.map((id) => row(id, id)), row("total")]),
  ];
}

/** Compares *b* with *a*: each figure is `a → b (change)`, a mean when a task ran more than once. */
export function compareResults(a: EvalResults, b: EvalResults): string {
  const ids = (r: EvalResults) => [...new Set(r.tasks.map((t) => t.task))];
  const scored = (r: EvalResults, id: string) =>
    r.tasks.filter((t) => t.task === id && isScored(t));
  const both = ids(a).filter((id) => ids(b).includes(id));
  const comparable = both.filter((id) => scored(a, id).length && scored(b, id).length);

  const lines = [...header(a, b), ""];
  const unscored = (r: EvalResults, id: string) =>
    r.tasks.filter((t) => t.task === id && !isScored(t)).length;
  for (const id of both) {
    lines.push(id);
    const missing = [
      ["a", unscored(a, id)],
      ["b", unscored(b, id)],
    ].filter(([, n]) => n);
    for (const [name, n] of missing) lines.push(`  ${n} not run or not scored in ${name}`);
    lines.push(
      ...(comparable.includes(id)
        ? table(metricRows([scored(a, id)], [scored(b, id)]))
        : ["  nothing to compare: left out of the total"]),
      "",
    );
  }
  for (const [name, r, other] of [
    ["a", a, b],
    ["b", b, a],
  ] as const)
    for (const id of ids(r).filter((i) => !ids(other).includes(i)))
      lines.push(`${id}`, `  only in ${name}: left out of the total`, "");

  const of = (r: EvalResults) => comparable.map((id) => scored(r, id));
  if (comparable.length)
    lines.push(
      `Total of ${comparable.length} task${comparable.length === 1 ? "" : "s"}`,
      ...table(metricRows(of(a), of(b))),
      "",
      ...standardsTable(of(a).flat(), of(b).flat()),
    );
  else lines.push("No task was scored in both files.");
  return lines.join("\n");
}
