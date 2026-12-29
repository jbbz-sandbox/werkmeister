/**
 * What fills a flow column (SW-1211): each ICM stage's time, and a PR's steps from its opening to its
 * release. Pure, over one run's or one PR's events, oldest first.
 */
import type { WaitStep } from "./metrics_report.js";

type Event = Record<string, unknown>;
/** One step of a PR; *from* and *to* are ms since the epoch. */
export interface Span {
  step: WaitStep;
  from: number;
  to: number;
}

const time = (e: Event) => Date.parse(String(e["at"]));
// shortcut: a guess at the longest wait for a runner; log each head's push time if heads get mixed up.
const RUNNER_WAIT_MS = 60 * 60_000;
const STEP_EVENTS: readonly unknown[] = ["pr.ready", "pr.draft", "pr.review", "pr.queue"];

/**
 * Each stage's ms, summed over its spans from the `stage.done` before it (the first turn for the first), so
 * a stage re-done after a later one adds its new time, and *end*, its last `stage.done`.
 */
export function stageTimes(
  events: Event[],
  firstTurn: string | undefined,
): Map<string, { ms: number; end: string }> {
  const out = new Map<string, { ms: number; end: string }>();
  let from = firstTurn ? Date.parse(firstTurn) : undefined;
  for (const e of events) {
    if (e["event"] !== "stage.done") continue;
    const to = time(e);
    // A first turn after the first stage's end: the transcripts that held the real one are pruned.
    if (from !== undefined && to >= from) {
      const stage = String(e["stage"]);
      out.set(stage, { ms: (out.get(stage)?.ms ?? 0) + to - from, end: String(e["at"]) });
    }
    from = to;
  }
  return out;
}

/**
 * One PR's time from `pr.open` to `pr.merged` (*now* while it is open, nothing when that is null), each
 * moment in one step: in the merge queue, else draft, in CI, approved, or awaiting review. None without a
 * ready, draft, review or queue line: such a PR can't be split.
 */
export function prSpans(events: Event[], now: number | null): Span[] {
  const at = (name: string) => events.find((e) => e["event"] === name);
  const [open, merged] = [at("pr.open"), at("pr.merged")];
  const start = open ? time(open) : Number.NaN;
  const end = merged ? time(merged) : (now ?? Number.NaN);
  const steps = events.filter((e) => STEP_EVENTS.includes(e["event"]));
  if (!steps.length || !(end > start)) return [];

  // GitHub logs no CI start: a head's runs from its first check, and the first head's from the PR's
  // opening, so the wait for a runner counts as CI. A longer gap: no pass saw the first head's result.
  const ci = events
    .filter((e) => e["event"] === "ci.result")
    .map((e, i) => {
      const from = time(e) - (Number(e["duration_ms"]) || 0);
      return { from: i === 0 && from - start < RUNNER_WAIT_MS ? start : from, to: time(e) };
    });
  const drafts = steps.filter((e) => e["event"] === "pr.ready" || e["event"] === "pr.draft");
  const queue = steps.filter((e) => e["event"] === "pr.queue");
  const lastEnqueue = queue.filter((e) => e["action"] === "enqueued").at(-1);

  const stepAt = (t: number): WaitStep => {
    const last = (es: Event[]) => es.filter((e) => time(e) <= t).at(-1);
    const q = last(queue);
    // Out for a failure and queued again later is still the queue; `merged` can land just before `pr.merged`.
    const requeued = lastEnqueue !== undefined && time(lastEnqueue) > t;
    if (
      q &&
      (q["action"] === "enqueued" ||
        q["reason"] === "merged" ||
        (q["reason"] === "failed" && requeued))
    )
      return "queue";
    const d = last(drafts);
    // Before the first change: made ready later, so it opened as a draft.
    if (d ? d["event"] === "pr.draft" : drafts[0]?.["event"] === "pr.ready") return "draft";
    if (ci.some((c) => c.from <= t && t < c.to)) return "ci";
    // A comment after a reviewer's decision leaves the decision standing.
    const decisions = new Map(
      steps
        .filter((e) => e["event"] === "pr.review" && e["decision"] !== "commented" && time(e) <= t)
        .map((e) => [e["reviewer"], e["decision"]]),
    );
    const said = [...decisions.values()];
    return said.includes("approved") && !said.includes("changes_requested") ? "approved" : "review";
  };

  const cuts = [start, end, ...steps.map(time), ...ci.flatMap((c) => [c.from, c.to])]
    .filter((t) => t >= start && t <= end)
    .sort((a, b) => a - b);
  const out: Span[] = [];
  for (const [i, from] of cuts.entries()) {
    const to = cuts[i + 1];
    if (to === undefined || to === from) continue;
    const step = stepAt(from);
    const prev = out.at(-1);
    if (prev?.step === step) prev.to = to;
    else out.push({ step, from, to });
  }
  return out;
}

/**
 * A released PR's wait for the batch (merged → its version PR queued) and the batch's own time (→ released);
 * none without a `release.queue` line. A PR merged with the batch already queued waited 0 for it.
 */
export function releaseSpans(events: Event[]): Span[] {
  const at = (name: string) => {
    const e = events.find((x) => x["event"] === name);
    return e && time(e);
  };
  const [merged, queued, released] = [at("pr.merged"), at("release.queue"), at("release")];
  if (merged === undefined || queued === undefined || released === undefined || released < merged)
    return [];
  const cut = Math.min(Math.max(queued, merged), released);
  return [
    { step: "batch", from: merged, to: cut },
    { step: "releasing", from: cut, to: released },
  ];
}
