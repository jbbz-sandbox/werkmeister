/**
 * Places a ticket when `issue create` files it (SW-1588): its component, its rank on the board and,
 * where one fits, its open group. The rules are the triage skill's (plugins/werkmeister/skills/triage/
 * SKILL.md step 3). Its report.py checks an order and stays the one checker; this picks a position
 * that adds no problem to it. issue-placement-verify.test.mjs runs the real report.py on the result.
 */

import type { ReposConfig } from "./config.js";
import type { Board, Issue, IssueTrackerStrategy } from "./issue_trackers/types.js";

/** triage SKILL.md step 3's cap, for a project with no `group_cap`. */
const DEFAULT_GROUP_CAP = 15;

/** Pasted logs and links cite code, they don't say what the ticket changes. */
const prose = (body: string) =>
  body.replace(/(```|~~~)[\s\S]*?\1/g, " ").replace(/https?:\/\/\S+/g, " ");
const spans = (body: string) => [...prose(body).matchAll(/`([^`\n]+)`/g)].map((m) => m[1].trim());

/** The repo paths a ticket names, without a trailing `:<line>`. */
export function namedFiles(body: string): string[] {
  const bare = prose(body).match(/(?<![\w/.-])(?:[\w.-]+\/)+[\w.-]+\.[A-Za-z]\w*/g) ?? [];
  const inSpans = spans(body).filter((s) => /^[\w.-]+(\/[\w.-]+)*\/?(:\d+)?$/.test(s));
  return [...new Set([...inSpans, ...bare].map((f) => f.replace(/:\d+$/, "").replace(/\/+$/, "")))];
}

/** The functions a ticket names: code spans like `runGate`, `code_named` or `run()`, not constants, paths or commands. */
export function namedFunctions(body: string): string[] {
  const names = spans(body).flatMap((s) => {
    const m = /^([A-Za-z_$][\w$]*)(\([^`]*\))?$/.exec(s);
    return m && (m[2] || (/[a-z][A-Z]|_/.test(m[1]) && /[a-z]/.test(m[1]))) ? [m[1]] : [];
  });
  return [...new Set(names)];
}

/** The components of *repos* (`repo.components` in each repo's fragment): name → path prefixes. */
export function componentsOf(repos: string[], config: ReposConfig): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const repo of repos)
    for (const [name, c] of Object.entries(config[repo]?.components ?? {}))
      out[name] = [...(out[name] ?? []), ...(typeof c === "string" ? [] : (c.paths ?? []))];
  return out;
}

/** The one component whose paths cover the named files (longest prefix wins), or why there is none. */
export function componentFor(
  files: string[],
  components: Record<string, string[]>,
): { component: string; file: string } | { why: string } {
  const prefixes = Object.entries(components)
    .flatMap(([name, paths]) => paths.map((p) => ({ name, p: p.replace(/\/+$/, "") })))
    .sort((a, b) => b.p.length - a.p.length);
  if (!files.length) return { why: "the ticket names no file" };
  const hits = new Map<string, string>();
  for (const f of files) {
    // An agent may write the path from its workspace's root: code/<repo>/src/a.ts.
    const names = [f, f.replace(/^(\.|code\/[\w.-]+)\//, "")];
    const hit = prefixes.find(({ p }) => names.some((n) => n === p || n.startsWith(`${p}/`)));
    if (hit && !hits.has(hit.name)) hits.set(hit.name, f);
  }
  const [first, ...more] = hits;
  if (!first) return { why: "no component covers the files it names" };
  if (more.length) return { why: `its files are in several: ${[...hits.keys()].join(", ")}` };
  return { component: first[0], file: first[1] };
}

/** Keys of *project* the body says it "Depends on" that *declared* lacks: report.py --verify wants each one linked. */
export function undeclaredDependencies(
  body: string,
  project: string,
  declared: string[],
): string[] {
  const keys = [...body.matchAll(/Depends on:?(.{0,200})/g)].flatMap(
    (m) => m[1].match(new RegExp(`\\b${project}-\\d+\\b`, "g")) ?? [],
  );
  return [...new Set(keys)].filter((k) => !declared.includes(k));
}

const PRIORITY: Record<string, number> = { highest: 0, high: 1, medium: 2, low: 3, lowest: 4 };
const priorityOf = (i: Pick<Issue, "priority">) =>
  PRIORITY[i.priority?.toLowerCase() ?? "medium"] ?? 2;
const isToDo = (i: Issue) => i.statusCategory === "new";
const isEpic = (i: Issue) => i.type === "Epic";

export interface NewCard {
  priority?: string;
  relates: string[];
  blocks: string[];
  blockedBy: string[];
}

/** `rankIssue`'s slot; both absent on an empty board, where any place is right. */
export type Slot = { after?: string; before?: string };

/**
 * Where *card* goes among *open*, the board's other open issues in rank order. Work in progress never
 * anchors it, but a started card can keep its old low rank, so the slot is beside a To Do card where one is.
 */
export function slotFor(card: NewCard, open: Issue[]): Slot | { why: string } {
  const cards = open.filter((i) => !isEpic(i));
  const at = (keep: (i: Issue) => boolean) => cards.flatMap((c, n) => (keep(c) ? [n] : []));
  const pri = priorityOf(card);

  const blocked = at((c) => card.blocks.includes(c.ref));
  const started = blocked.find((n) => !isToDo(cards[n]));
  if (started !== undefined)
    return { why: `it blocks ${cards[started].ref}, which is already started` };

  // Each bound is an insert index with the card that sets it. report.py flags any card, started or not,
  // that sits below this one with a higher priority; a lower one above it only while it is To Do.
  const higher = at((c) => priorityOf(c) < pri).at(-1);
  const blocker = at((c) => card.blockedBy.includes(c.ref)).at(-1);
  const floors = [higher, blocker].filter((n) => n !== undefined);
  const lo = floors.length ? Math.max(...floors) + 1 : 0;
  // On a mixed-up board a lower card can already sit above a higher one: only one below the floor can bind.
  const lower = at((c) => isToDo(c) && priorityOf(c) > pri).find((n) => n > (higher ?? -1));
  const ceilings = [lower, blocked[0]].filter((n) => n !== undefined);
  const hi = Math.min(cards.length, ...ceilings);
  if (lo > hi && lo - 1 === hi)
    return { why: `${cards[hi].ref} blocks it but has a lower priority` };
  if (lo > hi)
    return { why: `it can't sit both below ${cards[lo - 1].ref} and above ${cards[hi].ref}` };

  const related = at((c) => isToDo(c) && card.relates.includes(c.ref)).at(-1);
  const i = Math.min(hi, Math.max(lo, related === undefined ? hi : related + 1));
  const [prev, next] = [cards[i - 1], cards[i]];
  if (prev && (isToDo(prev) || !next)) {
    // A new issue starts at the bottom, so "below prev" alone would prove nothing about the move.
    const below = open[open.indexOf(prev) + 1];
    return { after: prev.ref, ...(below ? { before: below.ref } : {}) };
  }
  const first = next ?? open[0]; // no card at all: above the epics
  return first ? { before: first.ref } : {};
}

const KEY = /\b[A-Z][A-Z0-9]+-\d+\b/g;

/** The members *lead*'s newest group comment names, or null when it leads no group (report.py's `group_of`). */
export function groupMembers(lead: Issue): string[] | null {
  const newest = (lead.comments ?? [])
    .map((c) => c.body.trim())
    .filter((b) => b.startsWith("Grouped PR (") || b.startsWith("Superseded ("))
    .at(-1);
  if (!newest?.startsWith("Grouped PR (")) return null;
  const list = newest.slice(newest.indexOf(" for ") + 5).split("One commit per ticket")[0];
  return [...new Set(list.match(KEY) ?? [])].filter((k) => k !== lead.ref);
}

const workType = (i: Pick<Issue, "type">) => (i.type === "Bug" ? "bugfix" : "feature");
const projectKey = (ref: string) => ref.split("-")[0];

export interface GroupCard {
  ref: string;
  type?: string;
  component: string;
  body: string;
  blockedBy: string[];
}

/** The open group *card* joins, with its open members and the function they share, or why none. */
export function groupFor(
  card: GroupCard,
  open: Issue[],
  cap = DEFAULT_GROUP_CAP,
): { lead: string; members: string[]; shared: string } | { why: string } {
  const byRef = new Map(open.map((i) => [i.ref, i]));
  const kind = `${card.component} ${workType(card)}`;
  // A board can hold several projects, and an unattended run may write only in its own (SW-1460).
  const own = open.filter((i) => projectKey(i.ref) === projectKey(card.ref));
  const groups = own.flatMap((lead) => {
    const members = groupMembers(lead)?.filter((m) => byRef.has(m) && m !== card.ref);
    return members && lead.components?.includes(card.component) && workType(lead) === workType(card)
      ? [{ lead, members }]
      : [];
  });
  if (!groups.length) return { why: `no open ${kind} group` };
  const mine = new Set(namedFunctions(card.body));
  const same = groups.flatMap((g) => {
    const texts = [g.lead, ...g.members.map((m) => byRef.get(m))].map((i) => i?.description ?? "");
    const shared = texts.flatMap(namedFunctions).find((f) => mine.has(f));
    return shared ? [{ ...g, shared }] : [];
  });
  if (!same.length) return { why: `no open ${kind} group names a function this ticket names` };
  const blocker = card.blockedBy.find((k) => byRef.has(k));
  if (blocker) return { why: `${blocker} blocks it` };
  const waiting = same.filter((g) => isToDo(g.lead));
  if (!waiting.length)
    return { why: `${same[0].lead.ref} has already started; it waits for the next group` };
  // The lead and this ticket count too.
  const room = waiting.find((g) => g.members.length + 2 <= cap);
  if (!room) return { why: `${waiting[0].lead.ref}'s group is full (${cap})` };
  return { lead: room.lead.ref, members: room.members, shared: room.shared };
}

/** The triage skill's group comment (apply.py), word for word: next-wave and report.py read it. */
export function groupComment(lead: string, members: string[], url: (ref: string) => string | null) {
  const link = (ref: string) => (url(ref) ? `[${ref}](${url(ref)})` : ref);
  const date = new Date().toISOString().slice(0, 10);
  return (
    `Grouped PR (triage ${date}): ${link(lead)} leads one workspace and one PR for ` +
    `${members.map(link).join(", ")}. One commit per ticket so each can be reverted alone. ` +
    "Close each member when the PR ships."
  );
}

export interface PlaceRequest {
  ref: string;
  body: string;
  /** The component to set, or why there is none. */
  component: { component: string; file?: string } | { why: string };
  relates: string[];
  blocks: string[];
  blockedBy: string[];
  /** The project's name and its board; without a board nothing is ranked. */
  project: string;
  board?: Board;
  groupCap?: number;
  /** False: keep it out of any group. */
  group: boolean;
}

/** One line of what happened; `ok: false` is a step that was not done. */
export interface PlaceLine {
  ok: boolean;
  text: string;
}

type PlacingTracker = Pick<
  IssueTrackerStrategy,
  "fetchIssue" | "updateIssue" | "linkIssue" | "listOpen" | "rankIssue" | "url"
>;

async function read(tracker: PlacingTracker, ref: string): Promise<Issue> {
  const why: string[] = [];
  const issue = await tracker.fetchIssue(ref, why);
  if (!issue) throw new Error([`could not read ${ref}`, ...why].join(": "));
  return issue;
}

/** Those of *refs* that are open but not in *open*: the board's list can lag behind a ticket just filed. */
async function unlisted(tracker: PlacingTracker, refs: string[], open: Issue[]): Promise<Issue[]> {
  const missing = refs.filter((r) => !open.some((i) => i.ref === r));
  const issues = await Promise.all(missing.map((r) => read(tracker, r)));
  return issues.filter((i) => i.statusCategory !== "done");
}

/** Sets the filed issue's component, rank and group. Never throws: the issue exists, so each failure is a line. */
export async function placeIssue(tracker: PlacingTracker, req: PlaceRequest): Promise<PlaceLine[]> {
  const lines: PlaceLine[] = [];
  const say = (ok: boolean, text: string) => lines.push({ ok, text });
  const reason = (e: unknown) => (e as Error).message;

  let component = "";
  if ("why" in req.component) say(false, `No component: ${req.component.why}.`);
  else
    try {
      await tracker.updateIssue(req.ref, { component: req.component.component });
      component = req.component.component;
      say(
        true,
        `Component: ${component}${req.component.file ? ` (from ${req.component.file})` : ""}.`,
      );
    } catch (e) {
      say(false, `No component: ${reason(e)}.`);
    }

  const unplaced = (why: string) => {
    say(false, `Not placed: ${why}. /next-wave will ask about it.`);
    return lines;
  };
  if (!req.board) {
    say(false, `Not placed: project ${req.project} has no board.`); // /next-wave skips it too
    return lines;
  }
  if (!tracker.listOpen || !tracker.rankIssue) return unplaced("this tracker can't rank issues");
  let filed: Issue;
  let open: Issue[];
  try {
    filed = await read(tracker, req.ref);
    open = (await tracker.listOpen(req.board)).filter((i) => i.ref !== req.ref);
    const hidden = await unlisted(tracker, [...req.blocks, ...req.blockedBy], open);
    const own = hidden.find((i) => projectKey(i.ref) === projectKey(req.ref));
    if (own) return unplaced(`${own.ref} is open but not in the board's list`);
    const slot = slotFor({ ...req, priority: filed.priority }, open);
    if ("why" in slot) return unplaced(slot.why);
    if (slot.after || slot.before) await tracker.rankIssue(req.ref, slot);
    say(
      true,
      slot.after
        ? `Ranked ${req.ref} just below ${slot.after}.`
        : slot.before
          ? `Ranked ${req.ref} just above ${slot.before}.`
          : `${req.ref} is the only card on the board.`,
    );
    open.push(...hidden); // another project's blocker has no rank here, but still keeps it out of a group
  } catch (e) {
    return unplaced(reason(e));
  }

  if (!req.group || !component) return lines;
  try {
    say(...(await joinGroup(tracker, req, open, { ...req, component, type: filed.type })));
  } catch (e) {
    say(false, `Not grouped: ${reason(e)}.`);
  }
  return lines;
}

/**
 * Adds the card to its group. Jira has no lock, and the newest comment wins, so a triage or another
 * filing at the same moment can drop it: the lead is read again before and after the comment.
 */
async function joinGroup(
  tracker: PlacingTracker,
  req: PlaceRequest,
  open: Issue[],
  card: GroupCard,
): Promise<[ok: boolean, text: string]> {
  const no = (why: string): [boolean, string] => [false, `Not grouped: ${why}.`];
  const first = groupFor(card, open, req.groupCap);
  if ("why" in first) return no(first.why);
  const { lead } = first;
  const fresh = await read(tracker, lead);
  // The new comment replaces the member list, so a member the board doesn't list is dropped only when closed.
  const hidden = await unlisted(tracker, groupMembers(fresh) ?? [], open);
  const known = [...open.map((i) => (i.ref === lead ? fresh : i)), ...hidden];
  const group = groupFor(card, known, req.groupCap);
  if ("why" in group) return no(group.why);
  if (group.lead !== lead) return no(`${lead}'s group changed while this was filed`);
  const post = (members: string[]) =>
    tracker.updateIssue(lead, {
      comment: groupComment(lead, [...members, card.ref], (r) => tracker.url(r)),
    });
  await post(group.members);
  if (!req.relates.includes(lead)) await tracker.linkIssue?.(card.ref, lead);
  const after = await read(tracker, lead);
  if (!isToDo(after))
    return no(`${lead} started while this was filed; it waits for the next group`);
  const now = groupMembers(after);
  if (!now) return no(`${lead}'s group ended while this was filed`);
  if (!now.includes(card.ref)) {
    await post(now);
    if (!groupMembers(await read(tracker, lead))?.includes(card.ref))
      return no(`${lead}'s group changed while this was filed`);
  }
  return [true, `Added ${card.ref} to ${lead}'s group (both name \`${group.shared}\`).`];
}
