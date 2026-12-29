/**
 * Escaped defects for `metrics rebuild` (SW-1348): bugs linked to a ticket after it shipped, from the
 * event log's ships and each project tracker's bug links.
 */
import YAML from "yaml";
import { issueRefsOf, projectFor, projectOf, projectTracker } from "./issue_tracker.js";
import type { BugLink } from "./issue_trackers/types.js";
import type { MetricsEvent } from "./metrics.js";
import { readMetricsEvents } from "./metrics_report.js";
import type { Project } from "./projects.js";
import { warn } from "./reporter.js";

/** One closed run on a record branch; *shipped*: its close-out says so. */
export interface ClosedRun {
  workspace: string;
  /** Its `workspace.yml`, for the project and the grouped tickets; undefined when it can't be read. */
  yml: string | undefined;
  shipped: boolean;
}

type Event = Record<string, unknown>;
interface Ship {
  at: number;
  run: { workspace: string; run_id?: string };
}

function parseYml(text: string | undefined): Record<string, unknown> {
  try {
    return YAML.parse(text ?? "") ?? {};
  } catch {
    return {};
  }
}

/** Every ship of every ticket in *events*, by project: each `release`, or the merge for a shipped run that has none. */
function shipsByProject(runs: ClosedRun[], events: Event[]) {
  const ymls = runs.map((r) => ({ ...r, data: parseYml(r.yml) }));
  // A line from before run ids (SW-1140) has only the workspace's name.
  const runOf = (e: Event) =>
    ymls.find((r) =>
      e["run_id"] ? r.data["run_id"] === e["run_id"] : r.workspace === e["workspace"],
    );
  const idOf = (e: Event) => String(e["run_id"] ?? e["workspace"]);
  const released = new Set(events.filter((e) => e["event"] === "release").map(idOf));
  const out = new Map<string, { project: Project; ships: Map<string, Ship[]> }>();
  for (const e of events) {
    const run = runOf(e);
    const atMerge = e["event"] === "pr.merged" && run?.shipped && !released.has(idOf(e));
    if (e["event"] !== "release" && !atMerge) continue;
    const ship: Ship = {
      at: Date.parse(String(e["at"])),
      run: {
        workspace: String(e["workspace"]),
        ...(typeof e["run_id"] === "string" && { run_id: e["run_id"] }),
      },
    };
    const own = typeof e["ticket"] === "string" ? [e["ticket"]] : [];
    for (const ticket of new Set([...own, ...issueRefsOf(run?.data)])) {
      const project = projectFor({ project: projectOf(run?.data), text: ticket });
      if (!project) continue;
      const p = out.get(project.name) ?? { project, ships: new Map<string, Ship[]>() };
      out.set(project.name, p);
      p.ships.set(ticket, [...(p.ships.get(ticket) ?? []), ship]);
    }
  }
  return out;
}

/**
 * One `defect.escaped` per bug not in the log yet, at the time it was linked, on the workspace that last
 * shipped the ticket before that. A tracker that can't be read warns and adds nothing.
 */
export async function escapedDefects(
  runs: ClosedRun[],
): Promise<{ e: MetricsEvent; at: string }[]> {
  const events = readMetricsEvents();
  const logged = new Set(events.map((e) => e["event"] === "defect.escaped" && e["bug"]));
  const out: { e: MetricsEvent; at: string }[] = [];
  // shortcut: only bugs in the ticket's own project; ask every project's tracker if one team files bugs in another's.
  for (const { project, ships } of shipsByProject(runs, events).values()) {
    let links: BugLink[] = [];
    try {
      links = (await projectTracker(project).listBugLinks?.()) ?? [];
    } catch (err) {
      warn(`metrics rebuild: escaped defects of ${project.name}: ${(err as Error).message}`);
    }
    for (const { bug, to, at } of links.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
      const ship = (ships.get(to) ?? [])
        .filter((s) => s.at < Date.parse(at))
        .sort((a, b) => a.at - b.at)
        .at(-1);
      if (!ship || logged.has(bug)) continue;
      logged.add(bug);
      out.push({
        e: { event: "defect.escaped", ticket: to, bug, ...ship.run },
        at: new Date(at).toISOString(),
      });
    }
  }
  return out;
}
