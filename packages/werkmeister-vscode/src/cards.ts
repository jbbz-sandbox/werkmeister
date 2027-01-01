/**
 * The Workspaces view as wrapping cards: WsNode[] in, one HTML string out.
 *
 * Free of any `vscode` import, like build-tree.ts, so it runs under `node --test`.
 * Every value is escaped: names, labels and the agent's question are not ours.
 * No inline styles, since the view's CSP allows only the nonce'd stylesheet;
 * a colour is the class `colorClass` names.
 */

import { basename, dirname } from "node:path";
import type { AcpActivity } from "werkmeister-core/acp_relay";
import type { StatusStrip } from "werkmeister-ui";
import {
  type InTerminal,
  RELEASED_COLOR,
  TONE_COLORS,
  type WsCard,
  type WsNode,
} from "./build-tree.js";
import {
  hasReview,
  type ReviewCommit,
  type ReviewFile,
  type ReviewRepo,
  rowKey,
  statusColor,
} from "./review.js";

/** The only commands a click in the view may run; view.ts trusts exactly these. */
export const CARD_COMMANDS = [
  "sandbox.openIssue",
  "sandbox.openPr",
  "sandbox.openTerminal",
  "sandbox.startWork",
  "sandbox.pause",
  "sandbox.resume",
  "sandbox.configure",
  "sandbox.showMerged",
  "sandbox.openStageOutput",
];

/** The review's own clicks (SW-1749), which ReviewView answers. No VS Code commands. */
export const REVIEW_CLICKS = ["review", "review-commit", "review-file", "review-tick"] as const;

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** `charts.green` → `c-charts-green`, the class CARD_CSS gives `var(--vscode-charts-green)`. */
function colorClass(id?: string): string {
  return id ? `c-${id.replace(/\./g, "-")}` : "";
}

/** One rule per tone colour, in the theme's own variables so the cards follow it. */
export const CARD_CSS = [
  ...new Set([
    ...Object.values(TONE_COLORS),
    RELEASED_COLOR,
    ...["A", "D", "R", "M"].map(statusColor),
  ]),
]
  .map((id) => `.${colorClass(id)}{color:var(--vscode-${id.replace(/\./g, "-")})}`)
  .join("\n");

/**
 * What a right-click passes the command: the fields pickWorkspace() and the service
 * and PR commands read off a node. `webviewSection` is the node's contextValue, so the
 * `webview/context` clauses in package.json match it as `viewItem` clauses did.
 */
function context(n: WsNode): string {
  const data = {
    webviewSection: n.contextValue,
    preventDefaultContextMenuItems: true,
    workspace: n.workspace,
    service: n.service,
    pr: n.pr,
  };
  return ` data-vscode-context="${esc(JSON.stringify(data))}"`;
}

function action(
  tag: "a" | "button",
  command: string,
  id: string,
  label: string,
  extra = "",
): string {
  const attrs = `data-cmd="${command}" data-id="${esc(id)}"${extra}`;
  return tag === "a"
    ? `<a href="#" ${attrs}>${esc(label)}</a>`
    : `<button type="button" ${attrs}>${esc(label)}</button>`;
}

/** The pill on whichever tile the active terminal is showing (SW-864). */
const CHIP = `<span class="chip">In terminal</span>`;

/** The hover names where the link goes: Jira, GitHub, else the host. */
function trackerName(url: string): string {
  try {
    const host = new URL(url).hostname;
    if (host.endsWith("atlassian.net")) return "Jira";
    if (host === "github.com") return "GitHub";
    return host;
  } catch {
    return "the tracker";
  }
}

function line(cls: string, text: string | null | undefined): string {
  return text ? `<div class="${cls}">${esc(text)}</div>` : "";
}

/** SW-961: one segment per stage, like a GitHub Actions job bar; the count is in the hover and for screen readers. */
function stagesBar(pips: WsCard["pips"]): string {
  if (!pips.length) return "";
  const done = pips.filter((p) => p === "done").length;
  const label = `${done} of ${pips.length} stages done`;
  // The pips are the display model's fixed literals, so they need no escaping.
  return `<div class="stages" role="progressbar" aria-label="Stages" aria-valuemin="0" aria-valuemax="${pips.length}" aria-valuenow="${done}" aria-valuetext="${label}" title="${label}">${pips.map((p) => `<span class="${p}"></span>`).join("")}</div>`;
}

/**
 * SW-1508: `01 decisions.md · 02 spec.md`, one link per stage output file. A click sends only the
 * file's index (`data-arg`); the host opens `card.outputs[index]`, so the page never names a path.
 */
function outputsRow(n: WsNode): string {
  const outputs = n.card?.outputs ?? [];
  if (!outputs.length) return "";
  const links = outputs.map((o, i) => {
    const cls = o.proposed ? ` class="${colorClass(TONE_COLORS.needs)}"` : "";
    const label = `${o.stage.match(/^\d+/)?.[0]} ${o.file}`;
    const hover = `stages/${o.stage}/output/${o.file}`;
    return action(
      "a",
      "sandbox.openStageOutput",
      n.id,
      label,
      ` data-arg="${i}" title="Open ${esc(hover)}"${cls}`,
    );
  });
  return `<div class="outputs">${links.join(" · ")}</div>`;
}

/** How long a relayed line stays on the card; a finished turn is news for less. */
const LIVE_MS = 15 * 60_000;
const TURN_END_MS = 2 * 60_000;

/**
 * ACP relay (spike): the card's live line from the latest activity the daemon pushed, or null
 * once it is stale. `needs` asks for the needs-you colour.
 */
export function liveLine(a: AcpActivity, now: number): { text: string; needs: boolean } | null {
  const age = now - a.at;
  if (age > (a.kind === "turn-end" ? TURN_END_MS : LIVE_MS)) return null;
  return { text: `● ${a.text}`, needs: a.kind === "needs-you" };
}

/** The run's own verb (build-tree's `sessionAction`); containers are left to the right-click menu. */
const SESSION_BUTTON = {
  start: ["sandbox.startWork", "▶ Start work"],
  pause: ["sandbox.pause", "⏸ Pause"],
  resume: ["sandbox.resume", "▶ Resume"],
} as const;

/** From this many workspace cards on, those that ask nothing draw as one line and a progress bar (SW-865). */
const COLLAPSE_AT = 7;
/** The page's own click: view.ts flips the card between one line and whole. No VS Code command. */
const TOGGLE = "toggle";

/** `⌄ my-workspace  ◌ Working` over its progress bar, in one button: a click opens the card. */
function slimCard(n: WsNode): string {
  return `<button type="button" class="card slim" id="ws-${esc(n.id)}" data-cmd="${TOGGLE}" data-id="${esc(n.id)}" aria-expanded="false"${context(n)}><span class="chevron" aria-hidden="true"></span><span class="name">${esc(n.label)}</span><span class="${colorClass(n.icon.color)}">${esc(n.card?.state ?? "")}</span>${stagesBar(n.card?.pips ?? [])}</button>`;
}

/** The up arrow before an opened card's name, which a click closes again. */
const collapse = (n: WsNode) =>
  `<button type="button" data-cmd="${TOGGLE}" data-id="${esc(n.id)}" class="toggle" aria-expanded="true" aria-label="Collapse ${esc(n.label)}" title="Collapse"><span class="chevron up" aria-hidden="true"></span></button>`;

/** One card's review: what git said, and what the person ticked, opened and is looking at. */
export interface CardReview {
  repos: ReviewRepo[];
  /** Reviewed changes, by change id. */
  ticks: ReadonlySet<string>;
  open: boolean;
  /** Row keys of the commits that show their files. */
  openCommits: ReadonlySet<string>;
  /** Row key of the file opened last. */
  current?: string;
}

const reviewOf = (n: WsNode, o: RenderOptions) => n.workspace && o.reviews?.get(n.workspace.path);

/**
 * SW-1749: `› Review commits  1 of 3`, and once open the branch's commits and their files. Nothing when
 * there is nothing to review. `data-shown` names the row on show: view.ts scrolls to it when it changes.
 */
function reviewSection(n: WsNode, review: CardReview | undefined): string {
  if (!review || !hasReview(review.repos)) return "";
  const { repos, ticks, open } = review;
  const commits = repos.flatMap((r) => r.commits);
  const done = commits.filter((c) => c.files.every((f) => ticks.has(f.changeId))).length;
  const count = commits.length ? `${done} of ${commits.length}` : "git failed";
  const several = repos.length > 1;
  const list = (open ? repos : []).flatMap((r) => [
    several && !r.error
      ? line("repo", `${r.repo} · ${r.commits.length} commit${r.commits.length === 1 ? "" : "s"}`)
      : "",
    line(`pre ${colorClass(TONE_COLORS.err)}`, r.error && `${r.repo}: ${r.error}`),
    ...r.commits.map((c) => commitRows(n, c, review)),
  ]);
  const shown = open ? ` data-shown="${esc(`${n.id} ${review.current ?? ""}`)}"` : "";
  return [
    `<section class="review"${shown}>`,
    `<button type="button" class="line" data-cmd="review" data-id="${esc(n.id)}" aria-expanded="${open}">${arrow(open)}<span class="grow">Review commits</span><span class="dim">${count}</span></button>`,
    ...list,
    "</section>",
  ].join("");
}

const arrow = (open: boolean) =>
  `<span class="chevron${open ? "" : " right"}" aria-hidden="true"></span>`;

/** `attrs` for a click on a review row: the host looks the key up among its own rows. */
const rowClick = (cmd: (typeof REVIEW_CLICKS)[number], n: WsNode, row: ReviewCommit | ReviewFile) =>
  `data-cmd="${cmd}" data-id="${esc(n.id)}" data-arg="${esc(rowKey(row))}"`;

const tickBox = (n: WsNode, row: ReviewCommit | ReviewFile, name: string, on: boolean) =>
  `<input type="checkbox" ${rowClick("review-tick", n, row)} aria-label="Reviewed: ${esc(name)}"${on ? " checked" : ""}>`;

function commitRows(n: WsNode, c: ReviewCommit, review: CardReview): string {
  const done = c.files.filter((f) => review.ticks.has(f.changeId)).length;
  const hover = ` title="${esc(`${c.sha.slice(0, 8)}\n${c.message}`)}"`;
  const text = `<span class="grow">${esc(c.subject)}</span><span class="dim">${done}/${c.files.length}</span>`;
  if (!c.files.length) return `<div class="commit"><div class="line"${hover}>${text}</div></div>`;
  const open = review.openCommits.has(rowKey(c));
  const click = rowClick("review-commit", n, c);
  return [
    // The arrow is for the mouse only: the subject beside it is the same click, and one tab stop is enough.
    `<div class="commit"><span class="fold" aria-hidden="true" ${click}>${arrow(open)}</span>`,
    tickBox(n, c, c.subject, done === c.files.length),
    `<button type="button" class="line" ${click} aria-expanded="${open}"${hover}>${text}</button></div>`,
    ...(open ? c.files.map((f) => fileRow(n, f, review)) : []),
  ].join("");
}

function fileRow(n: WsNode, f: ReviewFile, review: CardReview): string {
  const folder = dirname(f.path);
  const hover = f.path === f.oldPath ? f.path : `${f.oldPath} → ${f.path}`;
  const current = rowKey(f) === review.current ? ` aria-current="true"` : "";
  return [
    `<div class="file">${tickBox(n, f, f.path, review.ticks.has(f.changeId))}`,
    `<button type="button" ${rowClick("review-file", n, f)} title="${esc(hover)}"${current}>${esc(basename(f.path))}`,
    folder === "." ? "" : ` <span class="dim">${esc(folder)}</span>`,
    `</button><span class="${colorClass(statusColor(f.status))}">${esc(f.status)}</span></div>`,
  ].join("");
}

function workspaceCard(n: WsNode, active: boolean, o: RenderOptions = {}, clicked = false): string {
  const card = n.card;
  if (!card) return "";
  const activity = n.workspace ? o.live?.get(n.workspace.name) : undefined;
  const live = activity ? liveLine(activity, o.now ?? Date.now()) : null;
  const services = n.children.filter((c) => c.kind === "service");
  const prs = n.children.filter((c) => c.kind === "pr");
  const url = n.workspace?.issueUrl;
  // The name is the issue link (SW-864); its hover says where it goes.
  const name = url
    ? action(
        "a",
        "sandbox.openIssue",
        n.id,
        n.label,
        ` class="name" title="Open ${esc(card.issueId ?? n.label)} in ${esc(trackerName(url))}"`,
      )
    : `<span class="name">${esc(n.label)}</span>`;
  // One line each: every PR with its state and CI in their own colours.
  const links = prs.map((p) => {
    const status = (p.pr?.status ?? [])
      .map((s) => `<span class="${colorClass(s.color)}">${esc(s.text)}</span>`)
      .join(" · ");
    return `${action("a", "sandbox.openPr", p.id, `${p.label} ↗`)} ${status}`;
  });
  // Nothing to open before the first start: Start work is the only button then (SW-1052).
  const open =
    card.action === "start"
      ? ""
      : card.needsYou
        ? action("button", "sandbox.openTerminal", n.id, "Answer in terminal", ` class="primary"`)
        : action("button", "sandbox.openTerminal", n.id, "Open terminal");
  return [
    `<article class="card${active ? " in-terminal" : ""}" id="ws-${esc(n.id)}"${context(n)}>`,
    `<div class="row">${clicked ? collapse(n) : ""}${name}<span class="${colorClass(n.icon.color)}">${esc(card.state)}</span>${active ? CHIP : ""}</div>`,
    line("dim", card.meta),
    stagesBar(card.pips),
    outputsRow(n),
    line("dim", card.phase),
    line(colorClass(card.activity?.color), card.activity?.text),
    live ? line(live.needs ? `live ${colorClass(TONE_COLORS.needs)}` : "live", live.text) : "",
    ...card.needs.map((n) => line(colorClass(TONE_COLORS.needs), n)),
    line(colorClass(TONE_COLORS.err), card.crash),
    links.map((l) => `<div>${l}</div>`).join(""),
    services.length
      ? `<div class="row">${services
          .map(
            (s) =>
              `<span class="svc"${context(s)}><span class="${colorClass(s.icon.color)}">${esc(s.glyph ?? "")}</span> ${esc(s.label)} <span class="dim">${esc(s.description)}</span></span>`,
          )
          .join("")}</div>`
      : "",
    `<div class="row">${open}${card.action ? action("button", SESSION_BUTTON[card.action][0], n.id, SESSION_BUTTON[card.action][1]) : ""}</div>`,
    reviewSection(n, reviewOf(n, o)),
    "</article>",
  ].join("");
}

/** One line when there are many, unless it is the active terminal's, needs you, or a click opened it or its review. */
function drawWorkspace(n: WsNode, many: boolean, active: boolean, o: RenderOptions): string {
  const slim = many && !active && !n.card?.needsYou;
  const clicked = slim && (o.opened?.has(n.id) === true || reviewOf(n, o)?.open === true);
  return slim && !clicked ? slimCard(n) : workspaceCard(n, active, o, clicked);
}

/** Host, legend and error rows: a label, its description, and the click the node carries. */
function plainCard(n: WsNode): string {
  const label =
    n.command && CARD_COMMANDS.includes(n.command)
      ? action("a", n.command, n.id, n.label)
      : `<span class="name ${colorClass(n.icon.color)}">${esc(n.label)}</span>`;
  return [
    `<article class="card">`,
    `<div class="row">${label}<span class="dim">${esc(n.description)}</span></div>`,
    n.kind === "error" ? line("dim pre", n.tooltip) : "",
    n.children
      .map(
        (c) =>
          `<div class="row"><span class="${colorClass(c.icon.color)}">${esc(c.label)}</span><span class="dim">${esc(c.description)}</span></div>`,
      )
      .join(""),
    "</article>",
  ].join("");
}

export interface RenderOptions {
  /** The tile the active terminal is showing; it alone gets the cue. */
  inTerminal?: InTerminal;
  /** The pinned strip above the cards (SW-1009). */
  strip?: StatusStrip;
  /** One dim line each under the strip, e.g. that live updates are off. */
  notices?: Iterable<string>;
  /** The title-bar toggle (SW-1003): leave out the cards {@link hiddenByToggle} picks. */
  hideMerged?: boolean;
  /** Node ids of the one-line cards a click opened (SW-865). */
  opened?: ReadonlySet<string>;
  /** ACP relay (spike): the latest activity the daemon pushed, by workspace name. */
  live?: ReadonlyMap<string, AcpActivity>;
  /** Each card's review, by workspace path. */
  reviews?: ReadonlyMap<string, CardReview>;
  /** The clock {@link liveLine} ages lines against; tests pin it. */
  now?: number;
}

/** Merged and waiting on a release with nothing asked but notices; a release or a need brings it back on the next poll. */
const hiddenByToggle = (n: WsNode) =>
  n.kind === "workspace" &&
  n.card?.waitingRelease === true &&
  (!n.card.needsYou || n.card.noticesOnly);

/** `3 hidden · waiting on release`, a click shows them again, so hidden work is never out of sight. */
function hiddenLine(count: number): string {
  if (!count) return "";
  return `<div>${action("a", "sandbox.showMerged", "", `${count} hidden · waiting on release`, ` class="dim"`)}</div>`;
}

/** A meter fraction as one of the `w0`…`w10` width classes: the CSP allows no inline style. */
const width = (f: number) => `w${Math.round(f * 10)}`;

/** The pinned strip: the host line and its meter, then the chips, each linking to the first card it counts. */
function strip(s: StatusStrip | undefined, hidden: number): string {
  const chips = (s?.chips ?? []).map((c) => {
    const cls = ` class="${colorClass(TONE_COLORS[c.tone])}"`;
    return c.first
      ? `<a href="#ws-${esc(c.first)}"${cls}>${esc(c.text)}</a>`
      : `<span${cls}>${esc(c.text)}</span>`;
  });
  const h = s?.host;
  const host = h
    ? `<span class="host" title="${esc(h.tooltip)}"><span class="${colorClass(TONE_COLORS[h.tone])}">${esc(h.text)}</span><span class="meter" aria-hidden="true"><span class="m-host ${width(h.meter.host)}"></span><span class="m-feat ${width(h.meter.features)}"></span></span></span>`
    : "";
  // Two rows at most at any width: the host line, then one chip row that scrolls sideways.
  const row = [...chips, hiddenLine(hidden)].filter(Boolean).join("");
  const body = host + (row ? `<div class="chips">${row}</div>` : "");
  return body ? `<header class="strip">${body}</header>` : "";
}

export function renderCards(nodes: WsNode[], o: RenderOptions = {}): string {
  const t = o.inTerminal;
  const shown = o.hideMerged
    ? nodes.filter((n) => !hiddenByToggle(n) || reviewOf(n, o)?.open)
    : nodes;
  const many = shown.filter((n) => n.kind === "workspace").length >= COLLAPSE_AT;
  // The counts still read every workspace, hidden or not.
  return [
    strip(o.strip, nodes.length - shown.length),
    ...[...(o.notices ?? [])].map((n) => line("notice dim", n)),
    ...shown.map((n) =>
      n.kind === "workspace"
        ? drawWorkspace(n, many, t?.kind === "workspace" && t.name === n.workspace?.name, o)
        : plainCard(n),
    ),
  ].join("");
}

/** Depth-first by id: a click names its node by id and never carries the node itself. */
export function findNode(nodes: WsNode[], id: string): WsNode | undefined {
  for (const n of nodes) {
    if (n.id === id) return n;
    const hit = findNode(n.children, id);
    if (hit) return hit;
  }
  return undefined;
}
