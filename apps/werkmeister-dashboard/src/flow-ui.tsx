/**
 * "Flow" dashboard tab (SW-782, design SW-772 § Q5): the flow board from the `metrics` tool, with
 * each card's age and wait, red past its column's p90. Card → workspace timeline → session row →
 * the session picker (the shared chat panel). Inline SVG; the repo has no chart dependency.
 */

import { useEffect, useRef, useState } from "react";
import type {
  MetricsRange,
  MetricsReport,
  TimelineEvent,
  TimelineStep,
} from "werkmeister-core/metrics_report";
import { ChatPanel } from "werkmeister-ui/chat-panel";
import { renderMarkdown } from "werkmeister-ui/lib/markdown";
import { Css } from "werkmeister-ui/theme";
import type { SessionUsage } from "werkmeister-ui/usage-widget";
import type { HostBridge } from "werkmeister-ui/workspace-ui";
import {
  horizontalStackedBarView,
  type StackBar,
  scatterView,
  stackedBarView,
  W,
} from "./lib/charts.js";
import {
  agentBars,
  COLUMN_FILL,
  COLUMN_LABEL,
  cardView,
  cyclePoints,
  flowTiles,
  formatMinutes,
  RANGES,
  STEP_LABEL,
  timeGoesBars,
  timelineView,
  WAIT_KEYS,
  WAIT_LABEL,
  WAIT_SEGMENTS,
  WAIT_STEPS,
  WORK_TYPES,
  waitBars,
  workTypeFill,
} from "./lib/flow-board.js";

/** A `workspace-usage` session row; the tool also returns these, the shared widget type omits them. */
type Session = SessionUsage & { firstTurn: string | null; lastTurn: string | null; turns: number };

const CSS = `
  .flow, .flow * { box-sizing: border-box; }
  .flow { font-family: var(--sd-sans); color: var(--sd-ink); padding: 16px 20px 40px; }
  .flow .ranges { display: flex; gap: 6px; margin: 4px 0 12px; padding: 0; border: 0; min-width: 0; }
  .flow .ranges button, .flow .sess {
    font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; color: var(--sd-ink);
    padding: 6px 12px; border: 1px solid var(--sd-ctl); border-radius: 8px; background: var(--sd-card);
  }
  .flow .ranges button[aria-pressed="true"] { background: var(--sd-accent); border-color: var(--sd-accent); color: var(--sd-on-accent); }
  .flow .load-status { color: var(--sd-muted); font-size: 13px; min-height: 1em; margin-bottom: 8px; }
  .flow .load-status.err { color: var(--sd-err); }
  .flow .board { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
  @media (max-width: 640px) { .flow .board { grid-template-columns: 1fr; } }
  .flow .col { background: var(--sd-hover); border: 1px solid var(--sd-line); border-radius: 10px; padding: 8px; min-width: 0; }
  .flow .col-h { font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; color: var(--sd-muted); margin: 2px 4px 8px; }
  .flow .empty { color: var(--sd-faint); font-size: 12px; margin: 4px; }
  .flow .card {
    display: block; width: 100%; text-align: left; font: inherit; font-size: 13px; color: var(--sd-ink); cursor: pointer;
    background: var(--sd-card); border: 1px solid var(--sd-line); border-radius: 8px; padding: 8px 10px; margin-bottom: 6px;
  }
  .flow .card.red { border-color: var(--sd-err-bd); background: var(--sd-err-bg); }
  .flow .card.sel { outline: 2px solid var(--sd-accent); }
  .flow .card .t { font-weight: 600; overflow-wrap: anywhere; }
  .flow .card .meta { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-top: 4px; color: var(--sd-muted); font-size: 12px; }
  .flow .chip { border: 1px solid var(--sd-line); border-radius: 999px; padding: 1px 7px; font-size: 11px; }
  .flow .badge { border-radius: 999px; padding: 1px 7px; font-size: 11px; background: var(--sd-warn-bg); border: 1px solid var(--sd-warn-bd); color: var(--sd-ink); }
  .flow .detail { margin-top: 20px; }
  .flow .detail h3 { font-size: 14px; margin: 0 0 8px; }
  .flow .tl { display: flex; gap: 8px; background: var(--sd-card); border: 1px solid var(--sd-line); border-radius: 8px; padding: 6px 8px; }
  .flow .tl-labels { display: flex; flex-direction: column; flex: none; }
  .flow .tl-labels span { height: 20px; line-height: 20px; font-size: 11px; color: var(--sd-muted); }
  .flow .tl svg { flex: 1; min-width: 0; height: 80px; display: block; }
  .flow .sessions { display: flex; flex-direction: column; gap: 6px; margin: 10px 0; }
  .flow .sess { text-align: left; font-weight: 400; display: flex; flex-wrap: wrap; gap: 4px 12px; }
  .flow .sess[aria-pressed="true"] { border-color: var(--sd-accent); }
  .flow .sess b { font-weight: 600; }
  .flow .grid2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin-top: 20px; }
  .flow .chart, .flow .tile { background: var(--sd-card); border: 1px solid var(--sd-line); border-radius: 10px; padding: 10px 12px; min-width: 0; }
  .flow .chart h3 { font-size: 14px; margin: 0 0 6px; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 6px; }
  .flow .chart .ranges { margin: 0; }
  .flow .chart .ranges button { padding: 3px 10px; font-size: 12px; }
  .flow .chart svg { display: block; width: 100%; overflow: visible; }
  .flow .cap { color: var(--sd-muted); font-size: 12px; }
  .flow .xlabels { display: flex; justify-content: space-between; font-size: 11px; color: var(--sd-muted); margin-top: 2px; }
  .flow .legend { display: flex; flex-wrap: wrap; gap: 4px 10px; font-size: 12px; color: var(--sd-muted); margin-top: 6px; }
  .flow .legend i { display: inline-block; width: 10px; height: 10px; border-radius: 2px; margin-right: 4px; vertical-align: -1px; }
  .flow .usage, .flow .tg { margin-top: 12px; }
  .flow .top { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 4px 0 12px; }
  .flow .top .ranges { margin: 0; }
  .flow select { font: inherit; font-size: 13px; padding: 4px 8px; border-radius: 6px; border: 1px solid var(--sd-line); background: var(--sd-card); color: var(--sd-ink); }
  .flow .tg-rows { display: flex; gap: 8px; }
  .flow .tg-rows > div { display: flex; flex-direction: column; flex: none; font-size: 12px; color: var(--sd-muted); }
  .flow .tg-rows > div span { height: 24px; line-height: 24px; white-space: nowrap; }
  .flow .tg-rows svg { flex: 1; min-width: 0; }
  .flow .tiles { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin: 6px 0 10px; }
  .flow .tile .v { font-size: 20px; font-weight: 600; overflow-wrap: anywhere; }
  .flow .tile .k, .flow .tile .s { color: var(--sd-muted); font-size: 12px; }
  @media (max-width: 720px) {
    .flow .grid2 { grid-template-columns: 1fr; }
    .flow .tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
`;

const H = 140;
const WAIT_FILL: Record<string, string> = {
  person: "var(--sd-warn)",
  capacity: "var(--sd-info)",
  pr: "var(--sd-pr)",
  gateRetry: "var(--sd-err)",
  release: "var(--sd-ok)",
  active: "var(--sd-accent)",
};
// SW-1211: a wait's steps are lighter shades of its own colour, darkening towards the merge or release.
for (const cause of ["pr", "release"] as const)
  WAIT_STEPS[cause].forEach((step, i, all) => {
    const share = Math.round(25 + (60 * i) / (all.length - 1));
    WAIT_FILL[step] = `color-mix(in srgb, ${WAIT_FILL[cause]} ${share}%, var(--sd-card))`;
  });
const SEGMENT_LABEL: Record<string, string> = { ...WAIT_LABEL, ...STEP_LABEL };

function XLabels({ cols }: { cols: string[] }) {
  if (!cols.length) return null;
  return (
    <div className="xlabels">
      <span>{cols[0]}</span>
      {cols.length > 1 && <span>{cols[cols.length - 1]}</span>}
    </div>
  );
}

function Bars({
  bars,
  keys,
  label,
  empty,
  minutesPer,
  tip,
}: {
  bars: StackBar[];
  keys: string[];
  label: string;
  empty: string;
  /** Minutes in one unit of the bar values: 60 for hours, 1 for minutes. */
  minutesPer: number;
  /** Tooltip text for one segment; `minutes` is the segment's value in minutes. */
  tip: (bar: string, key: string, minutes: number) => string;
}) {
  const v = stackedBarView(bars, keys, H);
  if (!v.bars.some((b) => b.segments.length)) return <div className="empty">{empty}</div>;
  return (
    <>
      <div className="xlabels">
        <span>{formatMinutes(v.yMax * minutesPer)}</span>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        height={H}
        role="img"
        aria-label={label}
      >
        {v.bars.flatMap((b) =>
          b.segments.map((s) => (
            <rect
              key={`${b.label}${s.key}`}
              x={b.x}
              y={s.y}
              width={b.width}
              height={s.height}
              fill={WAIT_FILL[s.key]}
            >
              <title>{tip(b.label, s.key, s.value * minutesPer)}</title>
            </rect>
          )),
        )}
      </svg>
      <XLabels cols={bars.map((b) => b.label)} />
    </>
  );
}

function CycleScatter({ report }: { report: MetricsReport }) {
  const c = cyclePoints(report);
  const v = scatterView(c.points, c.p50, c.p90, c.x0, c.x1, H);
  const rule = (y: number | null, stroke: string) =>
    y !== null && (
      <line
        x1={0}
        x2={W}
        y1={y}
        y2={y}
        stroke={stroke}
        strokeDasharray="6 4"
        vectorEffect="non-scaling-stroke"
      />
    );
  return (
    <section className="chart">
      <h3>Cycle time per ticket</h3>
      <div className="cap">
        In Progress → merged · p50 {formatMinutes(c.p50)} · p90 {formatMinutes(c.p90)}
      </div>
      {v.dots.length === 0 ? (
        <div className="empty">No merges in this range.</div>
      ) : (
        <>
          <div className="xlabels">
            <span>{formatMinutes(v.yMax)}</span>
          </div>
          <svg
            viewBox={`0 0 ${W} ${H}`}
            preserveAspectRatio="none"
            height={H}
            role="img"
            aria-label="Cycle time per ticket by merge date, with p50 and p90 lines"
          >
            {rule(v.p50Y, "var(--sd-accent)")}
            {rule(v.p90Y, "var(--sd-err)")}
            {v.dots.map((d, i) => {
              const type = c.points[i].workType;
              // A zero-length round-capped stroke stays a circle under preserveAspectRatio="none".
              const dot = (stroke: string, width: number) => (
                <path
                  d={`M${d.x} ${d.y} h0`}
                  stroke={stroke}
                  strokeWidth={width}
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                >
                  <title>{`${d.label} (${type}): ${formatMinutes(d.value)}${d.over ? ", past p90" : ""}`}</title>
                </path>
              );
              // Past p90 is a red ring, so the fill keeps showing the work type.
              return (
                <g key={d.label}>
                  {d.over && dot("var(--sd-err)", 13)}
                  {dot(workTypeFill(type), 8)}
                </g>
              );
            })}
          </svg>
          <div className="xlabels">
            <span>{new Date(c.x0).toISOString().slice(0, 10)}</span>
            <span>merged →</span>
            <span>{new Date(c.x1).toISOString().slice(0, 10)}</span>
          </div>
          <div className="legend">
            {[...new Set(c.points.map((p) => p.workType))].sort().map((t) => (
              <span key={t}>
                <i style={{ background: workTypeFill(t) }} />
                {t}
              </span>
            ))}
            <span>
              <i style={{ background: "var(--sd-err)" }} />
              ring: past p90
            </span>
          </div>
        </>
      )}
    </section>
  );
}

const TG_ROW = 24;
const TG_KEYS = Object.keys(COLUMN_LABEL) as (keyof typeof COLUMN_LABEL)[];

/** One bar per work type: the median minutes its finished runs spent in each column (SW-1212). */
function WhereTimeGoes({ report }: { report: MetricsReport }) {
  const bars = timeGoesBars(report);
  const v = horizontalStackedBarView(bars, TG_KEYS, W, TG_ROW);
  const height = bars.length * TG_ROW;
  return (
    <section className="chart tg">
      <h3>Where the time goes</h3>
      <div className="cap">
        Median minutes per column, by work type, of column visits that ended in range; n counts runs
        merged in range. Medians don't add up to the median cycle time.
      </div>
      {bars.length === 0 ? (
        <div className="empty">No finished runs in this range.</div>
      ) : (
        <>
          <div className="tg-rows">
            <div>
              {bars.map((b) => (
                <span key={b.label}>
                  {b.label} n={b.n}
                  {b.faded && " · few runs"}
                </span>
              ))}
            </div>
            <svg
              viewBox={`0 0 ${W} ${height}`}
              preserveAspectRatio="none"
              height={height}
              role="img"
              aria-label="Median minutes per flow column, one bar per work type"
            >
              {v.rows.flatMap((row, i) =>
                row.segments.map((s) => {
                  const tip = bars[i].tips[s.key];
                  return (
                    <rect
                      key={`${row.label}${s.key}`}
                      x={s.x}
                      y={row.y + 4}
                      width={s.width}
                      height={TG_ROW - 8}
                      fill={COLUMN_FILL[s.key as keyof typeof COLUMN_FILL]}
                      opacity={bars[i].faded ? 0.45 : 1}
                    >
                      <title>
                        {`${row.label} · ${COLUMN_LABEL[s.key as keyof typeof COLUMN_LABEL]}: p50 ${formatMinutes(tip.p50)}, p90 ${formatMinutes(tip.p90)}, ${tip.count} column visits`}
                      </title>
                    </rect>
                  );
                }),
              )}
            </svg>
            <div>
              {bars.map((b) => (
                <span key={b.label}>sum of medians {formatMinutes(b.sumOfMedians)}</span>
              ))}
            </div>
          </div>
          <div className="legend">
            {TG_KEYS.map((k) => (
              <span key={k}>
                <i style={{ background: COLUMN_FILL[k] }} />
                {COLUMN_LABEL[k]}
              </span>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

/** All, then the report's work types (or the built-ins before one loads). */
export function WorkTypeSelect({
  value,
  types,
  onChange,
}: {
  value: string;
  types: string[];
  onChange: (t: string) => void;
}) {
  const options = [...new Set([...types, ...(value === "all" ? [] : [value])])];
  return (
    <select aria-label="Work type" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="all">All work types</option>
      {options.map((t) => (
        <option key={t} value={t}>
          {t}
        </option>
      ))}
    </select>
  );
}

function Charts({ report }: { report: MetricsReport }) {
  const waits = waitBars(report);
  const legend = WAIT_SEGMENTS.filter(
    (k) => (WAIT_KEYS as string[]).includes(k) || waits.some((b) => b.values[k]),
  );
  return (
    <>
      <div className="grid2">
        <section className="chart">
          <h3>Wait time by cause, per week</h3>
          <Bars
            bars={waits}
            keys={WAIT_SEGMENTS}
            minutesPer={60}
            label="Stacked weekly bars of wait time by cause, PR and release waits split by step"
            empty="No waits in this range."
            tip={(week, k, m) => `${week}: ${formatMinutes(m)} ${SEGMENT_LABEL[k]}`}
          />
          <div className="legend">
            {legend.map((k) => (
              <span key={k}>
                <i style={{ background: WAIT_FILL[k] }} />
                {SEGMENT_LABEL[k]}
              </span>
            ))}
          </div>
        </section>
        <CycleScatter report={report} />
      </div>
      <WhereTimeGoes report={report} />
      <section className="chart usage">
        <h3>Cost and agent time</h3>
        <div className="cap">Closed runs in range.</div>
        <div className="tiles">
          {flowTiles(report.usage).map((t) => (
            <div key={t.label} className="tile">
              <div className="v">{t.value}</div>
              <div className="k">{t.label}</div>
              {t.sub && <div className="s">{t.sub}</div>}
            </div>
          ))}
        </div>
        <div className="cap">Agent time per day</div>
        <Bars
          bars={agentBars(report)}
          keys={["active"]}
          minutesPer={1}
          label="Active agent time per day"
          empty="No agent activity in this range."
          tip={(day, _k, m) => `${day}: ${formatMinutes(m)} active`}
        />
      </section>
    </>
  );
}

const ROWS = ["stage", "wait", "gate", "pr"] as const;
const FILL: Record<(typeof ROWS)[number], string> = {
  stage: "var(--sd-accent)",
  wait: "var(--sd-warn)",
  gate: "var(--sd-ok)",
  pr: "var(--sd-pr)",
};

function Timeline({ events, steps }: { events: TimelineEvent[]; steps?: TimelineStep[] }) {
  const { start, end, bars } = timelineView(events, new Date(), steps);
  if (!bars.length) return <div className="empty">No events logged for this run yet.</div>;
  // Stretched to the pane's width at a fixed height, so text never scales: the labels are HTML.
  const x = (t: number) => ((t - start) / Math.max(end - start, 1)) * 1000;
  return (
    <div className="tl">
      <div className="tl-labels" aria-hidden="true">
        {ROWS.map((r) => (
          <span key={r}>{r}</span>
        ))}
      </div>
      <svg
        viewBox="0 0 1000 80"
        preserveAspectRatio="none"
        role="img"
        aria-label="Workspace timeline: stages, waits, gate runs and PR steps"
      >
        {bars.map((b, i) => {
          const nthStage = bars.slice(0, i).filter((s) => s.kind === "stage").length;
          const point = b.from === b.to;
          return (
            <rect
              key={`${b.kind}${b.from}${b.label}`}
              x={point ? x(b.from) - 4 : x(b.from)}
              y={4 + ROWS.indexOf(b.kind) * 20}
              width={point ? 8 : Math.max(x(b.to) - x(b.from), 3)}
              height={12}
              fill={b.fail ? "var(--sd-err)" : b.step ? WAIT_FILL[b.step] : FILL[b.kind]}
              opacity={b.kind === "stage" && nthStage % 2 ? 0.65 : 1}
            >
              <title>
                {point
                  ? `${b.label} ${new Date(b.from).toLocaleString()}`
                  : `${b.label}: ${formatMinutes((b.to - b.from) / 60000)}`}
              </title>
            </rect>
          );
        })}
      </svg>
    </div>
  );
}

function Detail({
  bridge,
  workspace,
  active,
}: {
  bridge: HostBridge;
  workspace: string;
  active: boolean;
}) {
  const [report, setReport] = useState<MetricsReport | null>(null);
  const [usage, setUsage] = useState<{ sessions: Session[] } | null>(null);
  const [err, setErr] = useState("");
  const [session, setSession] = useState<string>();
  // The timeline is the whole run, so a range click doesn't refetch it; showing the tab again
  // does, so its open bars reach now (SW-1094).
  useEffect(() => {
    if (!active) return;
    let stale = false;
    Promise.all([
      bridge.callTool("metrics", { workspace }) as Promise<MetricsReport>,
      bridge.callTool("workspace-usage", { workspace }) as Promise<{ sessions: Session[] }>,
    ]).then(
      ([m, u]) => {
        if (stale) return;
        setErr("");
        setReport(m);
        setUsage(u);
      },
      (e: Error) => !stale && setErr(`Couldn't load ${workspace}: ${e.message}`),
    );
    return () => {
      stale = true;
    };
  }, [bridge, workspace, active]);
  const ref = useRef<HTMLElement>(null);
  // A card click or a `#flow/<workspace>` link (SW-1099) mounts this below the board: bring it into view.
  useEffect(() => ref.current?.scrollIntoView({ block: "start" }), []);
  return (
    <section ref={ref} className="detail" aria-label={`${workspace} timeline`}>
      <h3>{workspace}</h3>
      {err && <div className="load-status err">{err}</div>}
      {report ? (
        <Timeline events={report.timeline ?? []} steps={report.timelineSteps} />
      ) : (
        !err && <div className="load-status">Loading…</div>
      )}
      <div className="sessions">
        {usage?.sessions.map((s) => (
          <button
            key={s.sessionId}
            type="button"
            className="sess"
            aria-pressed={session === s.sessionId}
            onClick={() => setSession(s.sessionId)}
          >
            <b>{s.title || s.sessionId.slice(0, 8)}</b>
            <span>
              {s.firstTurn ? new Date(s.firstTurn).toLocaleString() : "—"} →{" "}
              {s.lastTurn ? new Date(s.lastTurn).toLocaleString() : "—"}
            </span>
            <span>{s.turns} turns</span>
            <span>
              {(
                s.totals.input +
                s.totals.output +
                s.totals.cacheCreation +
                s.totals.cacheRead
              ).toLocaleString()}{" "}
              tokens
            </span>
            {s.estUsd != null && <span>${s.estUsd.toFixed(2)}</span>}
          </button>
        ))}
      </div>
      {session && (
        <ChatPanel
          key={session}
          name={workspace}
          bridge={bridge}
          renderMarkdown={renderMarkdown}
          initialSessionId={session}
        />
      )}
    </section>
  );
}

/** `active`: the Flow tab is the one on screen. */
export function FlowTab({
  bridge,
  active,
  focus = null,
}: {
  bridge: HostBridge;
  active: boolean;
  /** A workspace a `#flow/<workspace>` link opened (SW-1099). */
  focus?: string | null;
}) {
  const [range, setRange] = useState<MetricsRange>("7d");
  const [workType, setWorkType] = useState("all");
  const [report, setReport] = useState<MetricsReport | null>(null);
  const [status, setStatus] = useState({ text: "Loading…", err: false });
  const [selected, setSelected] = useState<string | null>(focus);
  useEffect(() => {
    if (focus) setSelected(focus);
  }, [focus]);
  useEffect(() => {
    let stale = false;
    setStatus({ text: "Loading…", err: false });
    const args = { range, ...(workType !== "all" && { work_type: workType }) };
    (bridge.callTool("metrics", args) as Promise<MetricsReport>).then(
      (r) => {
        if (stale) return;
        setReport(r);
        setStatus({ text: "", err: false });
      },
      (e: Error) =>
        !stale && setStatus({ text: `Couldn't load the flow board: ${e.message}`, err: true }),
    );
    return () => {
      stale = true;
    };
  }, [bridge, range, workType]);

  return (
    <div className="flow">
      <Css id="wsd-flow" css={CSS} />
      <div className="top">
        <fieldset className="ranges" aria-label="Range">
          {RANGES.map(([r, label]) => (
            <button key={r} type="button" aria-pressed={r === range} onClick={() => setRange(r)}>
              {label}
            </button>
          ))}
        </fieldset>
        <WorkTypeSelect
          value={workType}
          types={report ? Object.keys(report.byWorkType) : WORK_TYPES}
          onChange={setWorkType}
        />
      </div>
      <div className={status.err ? "load-status err" : "load-status"}>{status.text}</div>
      {report && (
        <div className="board">
          {report.board.map((col) => (
            <div key={col.column} className="col">
              <div className="col-h">
                {COLUMN_LABEL[col.column]} · {col.wip}
              </div>
              {col.cards.length === 0 && <div className="empty">Nothing here</div>}
              {col.cards.map((c) => {
                const v = cardView(c);
                const cls = ["card", v.red && "red", selected === c.workspace && "sel"]
                  .filter(Boolean)
                  .join(" ");
                return (
                  <button
                    key={c.workspace}
                    type="button"
                    className={cls}
                    aria-label={`${v.title}, ${v.age} in ${COLUMN_LABEL[col.column]}${v.red ? (v.pooled ? ", past pooled p90 (few runs of its type)" : ", past p90") : ""}${v.badge ? `, waiting ${v.badge}` : ""}`}
                    onClick={() => setSelected(c.workspace)}
                  >
                    <div className="t">{v.title}</div>
                    <div className="meta">
                      {v.stage && <span className="chip">{v.stage}</span>}
                      <span>{v.age}</span>
                      {v.badge && <span className="badge">{v.badge}</span>}
                    </div>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
      {report && <Charts report={report} />}
      {report && selected && (
        <Detail key={selected} bridge={bridge} workspace={selected} active={active} />
      )}
    </div>
  );
}
