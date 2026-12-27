// SW-1588: the rules `issue create` places a new ticket by: one case per rule, one per reason it gives.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  componentFor,
  componentsOf,
  groupComment,
  groupFor,
  groupMembers,
  namedFiles,
  namedFunctions,
  placeIssue,
  slotFor,
  undeclaredDependencies,
} from "../dist/issue_placement.js";

const card = (ref, over = {}) => ({
  ref,
  type: "Task",
  priority: "Medium",
  statusCategory: "new",
  components: ["gate"],
  comments: [],
  ...over,
});
const started = (ref, over) => card(ref, { statusCategory: "indeterminate", ...over });
const low = (ref, over) => card(ref, { priority: "Low", ...over });
const high = (ref, over) => card(ref, { priority: "High", ...over });
const epic = (ref) => card(ref, { type: "Epic" });

// ---- component

test("namedFiles: code spans and bare paths, without line numbers, fences and URLs", () => {
  const body = [
    "`packages/x/gate.ts:57` and docs/a.md, again `packages/x/gate.ts`; the folder `plugins/hooks/`.",
    "See https://example.com/a/b.md and run `pr open`.",
    "```",
    "at packages/x/hidden.ts",
    "```",
  ].join("\n");
  assert.deepEqual(namedFiles(body), ["packages/x/gate.ts", "plugins/hooks", "docs/a.md"]);
});

test("componentsOf reads both forms, across repos", () => {
  const config = {
    a: { components: { gate: "pr gate", ui: { description: "d", paths: ["apps/ui"] } } },
    b: { components: { ui: { description: "d", paths: ["web"] } } },
  };
  assert.deepEqual(componentsOf(["a", "b", "gone"], config), { gate: [], ui: ["apps/ui", "web"] });
});

test("componentFor: the longest prefix wins, and a prefix ends at a folder", () => {
  const c = { core: ["src"], gate: ["src/gate.ts"], docs: [] };
  assert.deepEqual(componentFor(["src/gate.ts"], c), { component: "gate", file: "src/gate.ts" });
  assert.deepEqual(componentFor(["x.ts", "src/a.ts", "src/b.ts"], c), {
    component: "core",
    file: "src/a.ts",
  });
  for (const f of ["./src/gate.ts", "code/app/src/gate.ts"])
    assert.equal(componentFor([f], c).component, "gate");
  assert.match(componentFor(["srcs/a.ts"], c).why, /no component covers/);
  assert.match(componentFor([], c).why, /names no file/);
  assert.match(componentFor(["src/a.ts", "src/gate.ts"], c).why, /in several: core, gate/);
});

test("undeclaredDependencies: 'Depends on' keys of the project that no flag declares", () => {
  const body = "Depends on: SW-1, SW-2 and OT-3.\nSee SW-4.";
  assert.deepEqual(undeclaredDependencies(body, "SW", ["SW-1"]), ["SW-2"]);
  assert.deepEqual(undeclaredDependencies("depends on nothing", "SW", []), []);
});

// ---- rank

const none = { relates: [], blocks: [], blockedBy: [], priority: "Medium" };
const board = () => [
  started("WIP"),
  high("H1"),
  card("M1"),
  card("M2"),
  low("L1"),
  low("L2"),
  epic("E"),
];
const slot = (over, open = board()) => slotFor({ ...none, ...over }, open);

test("rank: the bottom of its own priority, above the Lows and the epics", () => {
  assert.deepEqual(slot({}), { after: "M2", before: "L1" });
  assert.deepEqual(slot({ priority: "High" }), { after: "H1", before: "M1" });
  assert.deepEqual(slot({ priority: "Low" }), { after: "L2", before: "E" });
});

test("rank: just below the lowest To Do ticket it relates to; a started one is no anchor", () => {
  assert.deepEqual(slot({ relates: ["M1", "H1"] }), { after: "M1", before: "M2" });
  assert.deepEqual(slot({ relates: ["WIP"] }), { after: "M2", before: "L1" });
  assert.deepEqual(slot({ relates: ["GONE"] }), { after: "M2", before: "L1" });
});

test("rank: relating never lifts it over a higher priority or drops it below a lower one", () => {
  assert.deepEqual(slot({ relates: ["L2"] }), { after: "M2", before: "L1" });
  assert.deepEqual(slot({ relates: ["H1"], priority: "Low" }), { after: "M2", before: "L1" });
});

test("rank: above every ticket it blocks, below every open blocker", () => {
  assert.deepEqual(slot({ blocks: ["M2", "M1"] }), { after: "H1", before: "M1" });
  assert.deepEqual(slot({ relates: ["M1"], blockedBy: ["M2"] }), { after: "M2", before: "L1" });
  // A started blocker counts, and the move is made beside a To Do card.
  const open = [started("W1"), card("M1")];
  assert.deepEqual(slot({ blockedBy: ["W1"], blocks: ["M1"] }, open), { before: "M1" });
});

test("rank: rules that can't all hold name the two keys", () => {
  assert.match(slot({ blockedBy: ["M2"], blocks: ["M1"] }).why, /below M2 and above M1/);
  assert.equal(slot({ blockedBy: ["L1"] }).why, "L1 blocks it but has a lower priority");
  assert.match(slot({ blocks: ["WIP"] }).why, /it blocks WIP, which is already started/);
});

test("rank: a mixed-up board: below the last higher card, whatever Low sits above that", () => {
  assert.deepEqual(slot({}, [low("L0"), high("H1"), card("M1"), low("L1")]), {
    after: "M1",
    before: "L1",
  });
  // Started cards keep an old low rank; a higher one still counts, as report.py checks it.
  assert.deepEqual(slot({}, [card("M1"), started("W", { priority: "High" })]), { after: "W" });
});

test("rank: a board with only epics, and an empty one", () => {
  assert.deepEqual(slot({}, [epic("E")]), { before: "E" });
  assert.deepEqual(slot({}, []), {});
});

// ---- group

test("namedFunctions: code spans shaped like a function, nothing else", () => {
  const body =
    "`runGate`, `code_named`, `run()`, `slotFor(card)`; not `pr open`, `gate`, `src/runGate.ts`, `MAX_SIZE`, `Bug` or plainText.";
  assert.deepEqual(namedFunctions(body), ["runGate", "code_named", "run", "slotFor"]);
});

const grouped = (lead, members) => ({ body: groupComment(lead, members, () => null) });

test("groupMembers reads the newest group comment; a Superseded one ends the group", () => {
  const lead = (...comments) => card("SW-1", { comments });
  assert.equal(groupMembers(lead()), null);
  assert.deepEqual(
    groupMembers(
      lead(grouped("SW-1", ["SW-9"]), grouped("SW-1", ["SW-2", "SW-3"]), { body: "hi" }),
    ),
    ["SW-2", "SW-3"],
  );
  assert.equal(
    groupMembers(lead(grouped("SW-1", ["SW-2"]), { body: "Superseded (triage 2): see SW-5" })),
    null,
  );
});

test("groupComment is triage's text, with links where the tracker has them", () => {
  const text = groupComment("SW-1", ["SW-2", "SW-3"], (k) => `https://x/browse/${k}`);
  assert.match(
    text,
    /^Grouped PR \(triage \d{4}-\d\d-\d\d\): \[SW-1\]\(https:\/\/x\/browse\/SW-1\) leads one workspace and one PR for \[SW-2\]\(.*\), \[SW-3\]\(.*\)\. One commit per ticket so each can be reverted alone\. Close each member when the PR ships\.$/,
  );
  assert.deepEqual(groupMembers(card("SW-1", { comments: [{ body: text }] })), ["SW-2", "SW-3"]);
});

const lead = (over) =>
  card("SW-1", { description: "`runGate`", comments: [grouped("SW-1", ["SW-2"])], ...over });
const mine = { ref: "SW-9", type: "Task", component: "gate", body: "`runGate`", blockedBy: [] };

test("group: the same component, work type and function joins it", () => {
  const open = [lead(), card("SW-2")];
  assert.deepEqual(groupFor(mine, open), { lead: "SW-1", members: ["SW-2"], shared: "runGate" });
  // A member can name it instead of the lead, and a Story is feature work too.
  const viaMember = [
    lead({ description: "" }),
    card("SW-2", { description: "`runGate`", type: "Story" }),
  ];
  assert.equal(groupFor({ ...mine, type: "Story" }, viaMember).lead, "SW-1");
  // A closed member (not on the open board) is dropped from the list.
  assert.deepEqual(groupFor(mine, [lead()]).members, []);
});

test("group: each rule that fails says so", () => {
  const why = (over, open = [lead(), card("SW-2")], cap) =>
    groupFor({ ...mine, ...over }, open, cap).why;
  assert.equal(why({ component: "docs" }), "no open docs feature group");
  assert.equal(why({ type: "Bug" }), "no open gate bugfix group");
  // The board also holds another project's group.
  assert.equal(why({ ref: "OT-9" }), "no open gate feature group");
  assert.match(why({ body: "`otherThing`" }), /names a function this ticket names/);
  assert.match(why({}, [lead({ statusCategory: "indeterminate" })]), /SW-1 has already started/);
  assert.equal(why({}, undefined, 2), "SW-1's group is full (2)");
  assert.equal(why({}, undefined, 3), undefined);
  assert.equal(why({ blockedBy: ["SW-2"] }), "SW-2 blocks it");
  assert.equal(why({ blockedBy: ["SW-77"] }), undefined); // a closed blocker
});

// ---- placeIssue: no step's failure escapes; each is one line

const request = (over = {}) => ({
  ...none,
  ref: "SW-9",
  body: "",
  component: { component: "gate" },
  project: "sw",
  board: { id: "7", ready: "Ready" },
  group: true,
  ...over,
});
const tracker = (over = {}) => ({
  fetchIssue: async (ref) => card(ref),
  updateIssue: async () => {},
  linkIssue: async () => {},
  listOpen: async () => [card("SW-1"), card("SW-9")],
  rankIssue: async () => {},
  url: () => null,
  ...over,
});
const place = async (t, r) => (await placeIssue(t, r)).map((l) => `${l.ok ? "+" : "-"} ${l.text}`);

test("placeIssue: sets, ranks, and says why it isn't grouped", async () => {
  const ranked = [];
  const t = tracker({ rankIssue: async (...a) => ranked.push(a) });
  assert.deepEqual(await place(t, request()), [
    "+ Component: gate.",
    "+ Ranked SW-9 just below SW-1.",
    "- Not grouped: no open gate feature group.",
  ]);
  assert.deepEqual(ranked, [["SW-9", { after: "SW-1" }]]);
});

test("placeIssue: a refused component still ranks, and then no group is tried", async () => {
  const refused = tracker({
    updateIssue: async () => {
      throw new Error("HTTP 400");
    },
  });
  const ranked = "+ Ranked SW-9 just below SW-1.";
  assert.deepEqual(await place(refused, request()), ["- No component: HTTP 400.", ranked]);
  assert.deepEqual(await place(tracker(), request({ component: { why: "none fit" } })), [
    "- No component: none fit.",
    ranked,
  ]);
  assert.deepEqual(await place(tracker(), request({ group: false })), [
    "+ Component: gate.",
    ranked,
  ]);
});

test("placeIssue: every way it can't rank ends in 'Not placed', never a throw", async () => {
  const last = async (t, r) => (await place(t, r)).at(-1);
  const boom = async () => {
    throw new Error("SW-9 did not move after 4 tries");
  };
  const end = "/next-wave will ask about it.";
  assert.equal(
    await last(tracker(), request({ board: undefined })),
    "- Not placed: project sw has no board.",
  );
  // The board's list can lag behind a blocker filed a moment ago.
  assert.equal(
    await last(tracker(), request({ blockedBy: ["SW-8"] })),
    `- Not placed: SW-8 is open but not in the board's list. ${end}`,
  );
  const closed = tracker({ fetchIssue: async (ref) => card(ref, { statusCategory: "done" }) });
  assert.match((await place(closed, request({ blockedBy: ["SW-8"] })))[1], /^\+ Ranked SW-9/);
  assert.equal(
    await last(tracker({ listOpen: undefined }), request()),
    `- Not placed: this tracker can't rank issues. ${end}`,
  );
  assert.equal(
    await last(tracker({ rankIssue: boom }), request()),
    `- Not placed: SW-9 did not move after 4 tries. ${end}`,
  );
  const unread = async (_ref, why) => (why.push("HTTP 500"), null);
  assert.equal(
    await last(tracker({ fetchIssue: unread }), request()),
    `- Not placed: could not read SW-9: HTTP 500. ${end}`,
  );
});
