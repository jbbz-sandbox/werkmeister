/**
 * The fake Jira's board (SW-1588): the issues on board 7 in rank order, and the writes `issue create`
 * makes. An issue filed in another project than SW is kept here too, but board 7 doesn't list it (SW-1557).
 * Test scaffolding like fixture_fakes.ts, which calls it: neither is in the npm tarball.
 * Only its own keys (SW-9001 up) answer here; `startFakeJira` serves every other issue.
 */

/** One issue on the board. Tests change `board` directly to set a scene. */
export interface FakeCard {
  key: string;
  summary: string;
  type: string;
  status: string;
  priority: string;
  components: string[];
  /** Wiki markup, as REST v2 returns it. */
  description: string;
  comments: string[];
  links: { type: string; inward?: string; outward?: string }[];
  created: string;
}

const CATEGORY: Record<string, string> = { "To Do": "new", Done: "done" };
const COMPONENTS = ["contracts", "gate", "workspace"];
const AT = "2026-01-02T03:04:05.000+0000";

export const fakeCard = (key: string, over: Partial<FakeCard> = {}): FakeCard => ({
  key,
  summary: `card ${key}`,
  type: "Task",
  status: "To Do",
  priority: "Medium",
  components: ["gate"],
  description: "",
  comments: [],
  links: [],
  created: AT,
  ...over,
});

const seed = () => [
  fakeCard("SW-9001", { status: "In Progress" }),
  fakeCard("SW-9002", {
    type: "Bug",
    components: ["contracts"],
    description: "{{renderStage}} drops a line.",
    comments: [
      "Grouped PR (triage 2026-01-02): SW-9002 leads one workspace and one PR for SW-9003. One commit per ticket so each can be reverted alone. Close each member when the PR ships.",
    ],
  }),
  fakeCard("SW-9003", { type: "Bug", components: ["contracts"] }),
  fakeCard("SW-9004", { priority: "Low" }),
  fakeCard("SW-9005", { type: "Epic" }),
];

type Reply = [code: number, json?: unknown];
const refuse = (code: number, why: string): Reply => [
  code,
  { errorMessages: [`fake jira: ${why}`] },
];

/** The card at *rank* as Jira's REST issue. */
const restIssue = (c: FakeCard, rank: number) => ({
  key: c.key,
  fields: {
    summary: c.summary,
    description: c.description,
    status: { name: c.status, statusCategory: { key: CATEGORY[c.status] ?? "indeterminate" } },
    priority: { name: c.priority },
    issuetype: { name: c.type },
    components: c.components.map((name) => ({ name })),
    labels: [],
    parent: null,
    assignee: null,
    created: c.created,
    updated: AT,
    statuscategorychangedate: AT,
    comment: { comments: c.comments.map((body) => ({ body })) },
    issuelinks: c.links.map((l) => ({
      type: { name: l.type },
      ...(l.inward ? { inwardIssue: { key: l.inward } } : {}),
      ...(l.outward ? { outwardIssue: { key: l.outward } } : {}),
    })),
    // A LexoRank sorts as text; the index does the same here.
    customfield_rank: String(rank).padStart(5, "0"),
  },
});

// biome-ignore lint/suspicious/noExplicitAny: a request body, read field by field as Jira would.
type Body = any;

/** `project = X [AND statusCategory …] [AND text ~ "a OR b"]`, the searches jira.ts makes; undefined for any other JQL. */
function search(board: FakeCard[], jql: string): Reply | undefined {
  const m =
    /^project = (\w+)(?: AND statusCategory (= "To Do"|!= Done))?(?: AND text ~ "(.*)")? ORDER BY /.exec(
      jql,
    );
  if (!m) return undefined;
  const [, project, category, text = ""] = m;
  const phrases = text.toLowerCase().split(" or ");
  const found = board.filter(
    (c) =>
      c.key.startsWith(`${project}-`) &&
      (!category || (category === "!= Done" ? c.status !== "Done" : c.status === "To Do")) &&
      // Like Jira's text ~: every word of a phrase, in any order.
      phrases.some((p) =>
        p
          .split(/\s+/)
          .every((w) =>
            [c.summary, c.description, ...c.comments].join("\n").toLowerCase().includes(w),
          ),
      ),
  );
  return [200, { issues: found.map((c) => restIssue(c, board.indexOf(c))) }];
}

/** The calls with a fixed path. */
const ROUTES: Record<string, (board: FakeCard[], body: Body) => Reply> = {
  "GET /rest/api/2/field": () => [200, [{ id: "customfield_rank", name: "Rank" }]],
  "GET /rest/agile/1.0/board/7/issue": (board) => {
    const issues = board
      .map(restIssue)
      .filter((r, i) => r.key.startsWith("SW-") && board[i]?.status !== "Done");
    return [200, { issues, total: issues.length }];
  },
  "POST /rest/api/2/issue": (board, { fields }) => {
    const last = Math.max(9100, ...board.map((c) => Number(c.key.split("-")[1])));
    const key = `${fields.project.key}-${last + 1}`;
    const { summary, description } = fields;
    const created = new Date().toISOString();
    board.push(
      fakeCard(key, { summary, description, type: fields.issuetype.name, components: [], created }),
    );
    return [201, { key }];
  },
  "POST /rest/api/2/issueLink": (board, body) => {
    const [from, to] = [body.inwardIssue.key, body.outwardIssue.key];
    for (const c of board) {
      if (c.key === from) c.links.push({ type: body.type.name, outward: to });
      if (c.key === to) c.links.push({ type: body.type.name, inward: from });
    }
    return [201];
  },
  "PUT /rest/agile/1.0/issue/rank": (board, body) => {
    const card = board.find((c) => c.key === body.issues[0]);
    const anchor = board.find((c) => c.key === (body.rankAfterIssue ?? body.rankBeforeIssue));
    if (!card || !anchor) return refuse(400, "no such issue to rank");
    board.splice(board.indexOf(card), 1);
    board.splice(board.indexOf(anchor) + (body.rankAfterIssue ? 1 : 0), 0, card);
    return [204];
  },
};

/** `GET` and `PUT /issue/<key>`, and `POST …/comment`, for a card on the board. */
function onCard(board: FakeCard[], card: FakeCard, call: string, body: Body): Reply | undefined {
  if (call === "GET") return [200, restIssue(card, board.indexOf(card))];
  if (call === "POST /comment") {
    card.comments.push(body.body);
    return [201, {}];
  }
  if (call !== "PUT") return undefined;
  const names: string[] = body.fields.components.map((c: { name: string }) => c.name);
  const unknown = names.find((n) => !COMPONENTS.includes(n));
  if (unknown) return refuse(400, `Component name '${unknown}' is not valid`);
  card.components = names;
  return [204];
}

/** The board and its request handler, which returns undefined for a path it doesn't serve. */
export function fakeBoard() {
  const board: FakeCard[] = seed();
  const properties = new Map<string, unknown>();
  const handle = (method: string, path: string, text: string): Reply | undefined => {
    const body: Body = text ? JSON.parse(text) : {};
    const route = ROUTES[`${method} ${path}`];
    if (route) return route(board, body);

    const property = /^\/rest\/api\/3\/project\/\w+\/properties\/(.+)$/.exec(path)?.[1];
    if (property && method === "PUT") properties.set(property, body);
    if (property)
      return properties.has(property)
        ? [200, { value: properties.get(property) }]
        : refuse(404, `no property ${property}`);

    const [, key, sub = ""] =
      /^\/rest\/api\/2\/issue\/([A-Z][A-Z0-9]*-\d+)(\/comment)?$/.exec(path) ?? [];
    const card = board.find((c) => c.key === key);
    if (card) return onCard(board, card, sub ? `${method} ${sub}` : method, body);

    return /^\/rest\/api\/2\/issue\/createmeta\/\w+\/issuetypes$/.test(path)
      ? [200, { issueTypes: ["Epic", "Task", "Story", "Bug"].map((name) => ({ name })) }]
      : undefined;
  };
  return { board, handle, search: (jql: string) => search(board, jql) };
}
