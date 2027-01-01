import assert from "node:assert/strict";
import { test } from "node:test";
import {
  boardUrl,
  buildTree,
  cliNotFoundNode,
  inTerminal,
  isForemanTerminal,
  stripOf,
} from "../out/build-tree.js";
import { CARD_COMMANDS, findNode, liveLine, REVIEW_CLICKS, renderCards } from "../out/cards.js";
import { reviewRepo } from "../scripts/snapshot-fixture.mjs";

const ws = (name, over = {}) => ({
  name,
  path: `/ws/${name}`,
  issueId: null,
  issueUrl: null,
  labels: [],
  ...over,
});

/** The model's agent word (SW-558), plus the session's question when it asked one. */
const ag = (id, since = null, question = null) => ({
  workspaceState: {
    phase: { id: "building", label: "Building", stage: null },
    activity: { id: "idle", label: "Idle", since: null, session: null },
    needs: question
      ? [
          {
            id: "question:s",
            kind: "question",
            what: question,
            since,
            action: "Answer it",
            source: "session",
          },
        ]
      : [],
    agent: { id, since },
  },
});

const st = (name, over = {}) => ({
  name,
  project: `werkmeister-${name}`,
  state: "down",
  running: 0,
  total: 0,
  slot: null,
  ports: null,
  services: [],
  claude: { state: null },
  ...ag("idle", null, null),
  stage: null,
  phase: null,
  autonomous: false,
  lastActivity: null,
  ...over,
});

const PR = "https://github.com/o/r/pull/1";
const tree = () =>
  buildTree(
    [ws("a", { issueId: "SW-1", issueUrl: "https://jira.example/browse/SW-1" })],
    [
      st("a", {
        state: "up",
        running: 1,
        total: 1,
        services: [{ name: "frontend", state: "healthy" }],
        stage: { index: 2, total: 4, name: "implement" },
        model: "opus",
        claude: { state: null },
        ...ag("needs-you", null, '<img src=x onerror="1">'),
      }),
    ],
    null,
    [],
    { prs: new Map([["a", [{ url: PR, state: "OPEN", ci: null, failingChecks: 0 }]]]) },
  );

test("a card carries the stage name, the model, the issue, each PR and each container", () => {
  const html = renderCards(tree());
  // Line 2, straight after the name and state (SW-864).
  assert.match(html, /<\/span><\/div><div class="dim">opus · stage 2\/4 implement<\/div>/);
  assert.match(
    html,
    /data-cmd="sandbox.openIssue" data-id="a" class="name" title="Open SW-1 in jira.example">a<\/a>/,
  );
  assert.match(html, /data-cmd="sandbox.openPr" data-id="a\/pr\/[^"]+">r#1 ↗/);
  assert.match(html, /●<\/span> frontend <span class="dim">healthy/);
  // Needs you: the terminal button is the primary one and says why.
  assert.match(
    html,
    /<button type="button" data-cmd="sandbox.openTerminal" data-id="a" class="primary">Answer in terminal/,
  );
});

test("a staged workspace's card shows one segment per stage, the done ones filled (SW-961)", () => {
  const html = renderCards(tree());
  // Straight under the meta line, stage 2 of 4: one done, one current, two to go.
  assert.match(
    html,
    /stage 2\/4 implement<\/div><div class="stages" role="progressbar" aria-label="Stages" aria-valuemin="0" aria-valuemax="4" aria-valuenow="1" aria-valuetext="1 of 4 stages done" title="1 of 4 stages done"><span class="done"><\/span><span class="current"><\/span><span class="next"><\/span><span class="next"><\/span><\/div>/,
  );
  const card = (over) => renderCards(buildTree([ws("a")], [st("a", over)], null, []));
  assert.match(
    card({ stage: { index: 1, total: 3, name: "research" } }),
    /aria-valuemax="3" aria-valuenow="0"/,
  );
  assert.doesNotMatch(card({}), /class="stages"/);
  assert.doesNotMatch(card({ phase: "implement" }), /class="stages"/);
});

test("a finished run's card keeps every segment done, with or without a lifecycle (SW-1271)", () => {
  const full =
    /aria-valuemax="4" aria-valuenow="4" aria-valuetext="4 of 4 stages done" title="4 of 4 stages done">(<span class="done"><\/span>){4}<\/div>/;
  const card = (lifecycle) => {
    const extra = { lifecycles: new Map(lifecycle ? [["a", lifecycle]] : []) };
    return renderCards(buildTree([ws("a")], [st("a", { finishedStages: 4 })], null, [], extra));
  };
  for (const lifecycle of [null, "ready", "pr-open", "merged", "shipped"])
    assert.match(card(lifecycle), full, String(lifecycle));
  assert.match(card("ready"), /Ready to open PR/);
});

// --- SW-1508: links to the stage output files, under the stages bar ---------

const out = (stage, file, proposed = false) => ({ stage, file, proposed });
const withOutputs = (outputs, over = {}) => {
  const nodes = buildTree([ws("a")], [st("a", over)], null, [], {
    outputs: new Map([["a", outputs]]),
  });
  return { nodes, html: renderCards(nodes) };
};

test("a card links each stage output file right under the stages bar, before the phase line", () => {
  const { nodes, html } = withOutputs(
    [
      out("01_research", "decisions.md"),
      out("01_research", "inventory.md"),
      out("02_spec", "spec.md"),
    ],
    {
      stage: { index: 3, total: 4, name: "implement" },
      workspaceState: {
        ...ag("working").workspaceState,
        phase: { id: "pr-open", label: "PR open", stage: null },
      },
    },
  );
  assert.match(
    html,
    /<span class="next"><\/span><\/div><div class="outputs"><a href="#" data-cmd="sandbox.openStageOutput" data-id="a" data-arg="0" title="Open stages\/01_research\/output\/decisions.md">01 decisions.md<\/a> · <a [^>]*data-arg="1"[^>]*>01 inventory.md<\/a> · <a [^>]*data-arg="2" title="Open stages\/02_spec\/output\/spec.md">02 spec.md<\/a><\/div><div class="dim">PR open<\/div>/,
  );
  // The host finds the node by id and reads the file by index; the page sends no path.
  for (const [, cmd, id] of html.matchAll(/data-cmd="([^"]+)" data-id="([^"]*)"/g)) {
    assert.ok(CARD_COMMANDS.includes(cmd), cmd);
    assert.ok(findNode(nodes, id), id);
  }
  assert.deepEqual(findNode(nodes, "a").card.outputs[2], out("02_spec", "spec.md"));
});

test("no stages, empty outputs or a JIT workspace: no outputs row", () => {
  assert.doesNotMatch(withOutputs([]).html, /class="outputs"/);
  assert.doesNotMatch(withOutputs([], { phase: "implement" }).html, /class="outputs"/);
  // No map at all (the first poll before it lands): no row, and an empty field.
  const nodes = buildTree([ws("a")], [st("a")], null, []);
  assert.deepEqual(nodes[0].card.outputs, []);
  assert.doesNotMatch(renderCards(nodes), /class="outputs"/);
});

test("the row stays on a card with no stages bar", () => {
  const { html } = withOutputs([out("04_propose", "pr-werkmeister.md")]);
  assert.doesNotMatch(html, /class="stages"/);
  assert.match(html, /<div class="outputs"><a [^>]*>04 pr-werkmeister.md<\/a><\/div>/);
});

test("a gate waiting on the person is in the needs-you colour; a decided file is not", () => {
  const { html } = withOutputs([
    out("01_research", "decisions.md", true),
    out("02_spec", "spec.md"),
  ]);
  assert.match(html, /data-arg="0" title="[^"]+" class="c-charts-yellow">01 decisions.md/);
  assert.match(html, /data-arg="1" title="[^"]+">02 spec.md/);
});

test("an output file name is escaped", () => {
  const { html } = withOutputs([out("01_research", '<img src=x onerror="1">.md')]);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /01 &#60;img src=x onerror=&#34;1&#34;&#62;.md<\/a>/);
});

test("the card's one button acts on the run: start it, hold it, or pick it back up", () => {
  const card = (over) => renderCards(buildTree([ws("a")], [st("a", over)], null, []));
  const button = (html) =>
    html.match(/data-cmd="sandbox\.(startWork|pause|resume)" data-id="a">([^<]+)/);
  // Nobody has started it: no turn ever signalled, first stage at most.
  assert.equal(button(card({}))[2], "▶ Start work");
  assert.equal(button(card({ stage: { index: 1, total: 4, name: "scope" } }))[1], "startWork");
  // A live run, or containers still running under a finished one.
  const working = ag("working", "2026-10-22T10:00:00Z");
  assert.equal(button(card(working))[2], "⏸ Pause");
  assert.equal(
    button(card({ state: "up", running: 1, total: 1, lastActivity: "2026-10-22T10:00:00Z" }))[1],
    "pause",
  );
  const paused = { at: "2026-10-22T10:00:00Z", containers: [] };
  assert.equal(button(card({ state: "paused", paused, ...working }))[2], "▶ Resume");
  // Past the first stage with nothing live and nothing running: nothing to start or hold.
  assert.equal(button(card({ stage: { index: 3, total: 4, name: "verify" } })), null);
  assert.doesNotMatch(card({ state: "up", running: 1, total: 1 }), /sandbox\.up"/);
});

test("SW-1052: a never-started workspace shows only Start work; a stopped one started before keeps Open terminal", () => {
  const card = (over) => renderCards(buildTree([ws("a")], [st("a", over)], null, []));
  const terminal = /data-cmd="sandbox\.openTerminal"/;
  assert.doesNotMatch(card({}), terminal);
  assert.match(card({}), /sandbox\.startWork/);
  // Stopped, nothing running, but a turn ran before: the session is there to continue.
  assert.match(card({ lastActivity: "2026-10-22T10:00:00Z" }), terminal);
  assert.match(card({ stage: { index: 3, total: 4, name: "verify" } }), terminal);
});

/** SW-1749: workspace `a`'s card with a review over *repos*. */
const reviewed = (repos, over = {}, status = {}) =>
  renderCards(buildTree([ws("a")], [st("a", status)], null, []), {
    reviews: new Map([
      ["/ws/a", { repos, ticks: new Set(), open: false, openCommits: new Set(), ...over }],
    ]),
  });
const API = reviewRepo("api", [
  ["aaaaaaaaaa", "SW-1 one", [["M", "src/a.py"]]],
  [
    "bbbbbbbbbb",
    "SW-2 two",
    [
      ["R", "docs/new.md", "docs/old.md"],
      ["D", "gone.txt"],
    ],
  ],
  ["cccccccccc", "empty", []],
]);
const text = (html) =>
  html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

test("SW-1749: a card has a review line only with commits to review, closed, with its count, started or not", () => {
  assert.doesNotMatch(reviewed([]), /review/i);
  assert.doesNotMatch(reviewed([reviewRepo("api", [])]), /review/i);
  for (const status of [{}, ag("working", "2026-10-22T10:00:00Z")]) {
    const html = reviewed([API], { ticks: new Set(["api aaaaaaaaaa src/a.py"]) }, status);
    assert.match(
      html,
      /<button type="button" class="line" data-cmd="review" data-id="a" aria-expanded="false">/,
    );
    // The commit with no files has nothing left to read, so it counts as done.
    assert.match(text(html), /Review commits 2 of 3$/);
    assert.doesNotMatch(html, /SW-1 one|data-shown/);
  }
});

test("SW-1749: an open review lists commits, and files only under an open commit, with letter, folder, tick and highlight", () => {
  const html = reviewed([API], {
    open: true,
    openCommits: new Set(["api/bbbbbbbbbb"]),
    ticks: new Set(["api bbbbbbbbbb gone.txt"]),
    current: "api/bbbbbbbbbb/docs/new.md",
  });
  assert.match(
    text(html),
    /Review commits 1 of 3 SW-1 one 0\/1 SW-2 two 1\/2 new\.md docs R gone\.txt D empty 0\/0$/,
  );
  assert.match(html, /title="docs\/old\.md → docs\/new\.md" aria-current="true">new\.md/);
  assert.equal(html.match(/aria-current/g).length, 1);
  assert.match(html, /class="c-gitDecoration-deletedResourceForeground">D</);
  assert.match(html, /aria-label="Reviewed: gone\.txt" checked>/);
  assert.equal(html.match(/ checked>/g).length, 1);
  assert.match(html, /data-shown="a api\/bbbbbbbbbb\/docs\/new\.md"/);
});

test("SW-1749: the review works from the keyboard: buttons that say if they are open, labelled checkboxes, one stop per click", () => {
  const html = reviewed([API], { open: true, openCommits: new Set(["api/aaaaaaaaaa"]) });
  const rows = [...html.matchAll(/<(\w+)([^>]*data-cmd="(review[^"]*)"[^>]*)>/g)];
  for (const [, tag, attrs, cmd] of rows) {
    if (attrs.includes('aria-hidden="true"')) continue;
    assert.equal(tag, cmd === "review-tick" ? "input" : "button", attrs);
    if (tag === "input") assert.match(attrs, /type="checkbox".*aria-label="Reviewed: /);
    else if (cmd !== "review-file") assert.match(attrs, /aria-expanded="(true|false)"/);
  }
  assert.deepEqual(
    rows.filter(([, , a]) => !a.includes("aria-hidden")).map(([, , , cmd]) => cmd),
    [
      "review",
      ...["review-tick", "review-commit", "review-tick", "review-file"],
      ...["review-tick", "review-commit"],
    ],
  );
  for (const cmd of REVIEW_CLICKS) assert.ok(!CARD_COMMANDS.includes(cmd));
});

test("SW-1749: several repos each get a heading, one gets none; a git error shows, and shows the line by itself", () => {
  const web = reviewRepo("web", [["dddddddddd", "SW-3 web", [["A", "x.ts"]]]]);
  assert.match(text(reviewed([API, web], { open: true })), /0\/0 web · 1 commit SW-3 web 0\/1$/);
  assert.doesNotMatch(reviewed([API], { open: true }), /api ·/);

  const broken = reviewRepo("db", [], "fatal: bad <revision>");
  assert.match(text(reviewed([broken])), /Review commits git failed$/);
  assert.match(
    reviewed([broken], { open: true }),
    /class="pre c-errorForeground">db: fatal: bad &#60;revision&#62;</,
  );
  assert.match(text(reviewed([API, broken])), /Review commits 1 of 3$/);
});

test("SW-1749: repo, subject and path are escaped, in text and attributes", () => {
  const bad = `<img src="x">'`;
  const repo = reviewRepo(bad, [["eeeeeeeeee", bad, [["A", `${bad}/${bad}`]]]]);
  const html = reviewed([repo, API], {
    open: true,
    openCommits: new Set([`${bad}/eeeeeeeeee`]),
    current: `${bad}/eeeeeeeeee/${bad}/${bad}`,
  });
  assert.match(html, /aria-current/);
  assert.doesNotMatch(html, /<img|src="x"/);
});

test("each PR gets a line of its own, its status in its own colour; the issue is the name", () => {
  const pr = (over) => ({ url: PR, state: "OPEN", ci: null, failingChecks: 0, ...over });
  const card = (prs) =>
    renderCards(
      buildTree([ws("a", { issueId: "SW-1" })], [st("a")], null, [], {
        prs: new Map([["a", prs]]),
      }),
    );
  const open = card([pr(), pr({ url: "https://github.com/o/r/pull/2" })]);
  // No issue URL: the name is plain text and there is no separate issue line.
  assert.match(open, /<span class="name">a<\/span>/);
  assert.doesNotMatch(open, /SW-1/);
  assert.match(open, /<div><a [^>]+>r#1 ↗<\/a> /);
  assert.equal(open.match(/<div><a [^>]+>r#\d ↗/g).length, 2);
  assert.match(open, /<span class="c-charts-green">Open<\/span>/);
  assert.match(
    card([pr({ ci: "fail", failingChecks: 2 })]),
    /<span class="c-errorForeground">CI ✗ 2 failing<\/span>/,
  );
  assert.match(card([pr({ state: "MERGED" })]), /<span class="c-charts-purple">Merged<\/span>/);
  assert.match(
    card([pr({ state: "MERGED", release: "v1.2.0" })]),
    /<span class="c-charts-blue">Released v1.2.0<\/span>/,
  );
});

test("nothing a workspace supplies reaches the page as markup", () => {
  const html = renderCards(tree());
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&#60;img src=x onerror=&#34;1&#34;&#62;/);
});

test("a right-click gets the node's contextValue and the fields the commands read", () => {
  const [, raw] = renderCards(tree()).match(
    /<article class="card" id="ws-a" data-vscode-context="([^"]+)"/,
  );
  const ctx = JSON.parse(raw.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)));
  assert.equal(ctx.webviewSection, "workspace:up");
  assert.deepEqual([ctx.workspace.name, ctx.workspace.path], ["a", "/ws/a"]);
});

test("every click names an allowed command and a node the host can find", () => {
  const nodes = [...tree(), cliNotFoundNode("boom")];
  const clicks = [...renderCards(nodes).matchAll(/data-cmd="([^"]+)" data-id="([^"]*)"/g)];
  assert.equal(clicks.length, 5);
  for (const [, cmd, id] of clicks) {
    assert.ok(CARD_COMMANDS.includes(cmd), cmd);
    if (id) assert.ok(findNode(nodes, id), id);
  }
});

// --- SW-864: the cue on whichever tile the active terminal shows -------------

test("a terminal's cwd names a workspace, the workspaces root, or nothing", () => {
  const list = [
    { name: "a", path: "/ws/a" },
    { name: "a-inner", path: "/ws/a/inner" },
  ];
  assert.deepEqual(inTerminal(list, "/ws/a", "/ws"), { kind: "workspace", name: "a" });
  assert.deepEqual(inTerminal(list, "/ws/a/src", "/ws"), { kind: "workspace", name: "a" });
  assert.deepEqual(inTerminal(list, "/ws/a/inner/x", "/ws"), {
    kind: "workspace",
    name: "a-inner",
  });
  assert.deepEqual(inTerminal(list, "/ws/", "/ws"), { kind: "root" });
  assert.equal(inTerminal(list, "/ws/other", "/ws"), null);
  assert.equal(inTerminal(list, "/home/me", "/ws"), null);
  assert.equal(inTerminal(list, undefined, "/ws"), null);
});

test("exactly one tile gets the cue: the card, or none (the root chat has no tile since SW-1009)", () => {
  const nodes = buildTree([ws("a"), ws("b")], [st("a"), st("b")], null, []);
  const cued = (t) =>
    [
      ...renderCards(nodes, { inTerminal: t }).matchAll(
        /<(article|section) class="card[^"]*in-terminal[^"]*"( id="([^"]+)")?/g,
      ),
    ].map((m) => m[3] ?? "master");
  assert.deepEqual(cued({ kind: "workspace", name: "b" }), ["ws-b"]);
  assert.deepEqual(cued({ kind: "root" }), []);
  assert.deepEqual(cued(null), []);
  assert.deepEqual(cued({ kind: "workspace", name: "gone" }), []);
  assert.doesNotMatch(renderCards(nodes, { inTerminal: { kind: "root" } }), /In terminal/);
});

// SW-1009: the pinned strip replaces the Master control and Host cards.
test("the strip is pinned, links each chip to its first card, and shows the host line", () => {
  const needs = ag("needs-you", null, "?");
  const statuses = [st("a", { state: "up" }), st("b", needs), st("c", needs)];
  const extra = {
    host: { load: [14.6, 9.2, 8], cores: 12, featureCpuPercent: 358.4 },
    infra: { state: "partial", services: [{ name: "caddy", state: "down" }] },
  };
  const nodes = buildTree([ws("a"), ws("b"), ws("c")], statuses, null, [], extra);
  const html = renderCards(nodes, { strip: stripOf(nodes, statuses, extra) });
  assert.match(
    html,
    /^<header class="strip"><span class="host" title="load 1 · 5 · 15 min: 14\.6 · 9\.2 · 8 on 12 cores"><span class="c-charts-yellow">host 122% · features 3\.6 of 12 cores<\/span><span class="meter" aria-hidden="true"><span class="m-host w10"><\/span><span class="m-feat w3"><\/span><\/span><\/span><div class="chips"><a href="#ws-b" class="c-charts-yellow">● 2 need you<\/a><a href="#ws-a" class="c-charts-green">1 running<\/a><span class="c-errorForeground">infra: caddy down<\/span><\/div><\/header>/,
  );
  assert.doesNotMatch(html, /Master control|Triage, backlog|stalled|waiting|<section/);
  // A host row no longer leads the tree: the strip carries it.
  assert.equal(nodes[0].id, "a");
  // Nothing to count and no sweep yet: no strip at all.
  const idle = buildTree([ws("a")], [st("a")], null, []);
  assert.doesNotMatch(renderCards(idle, { strip: stripOf(idle, [st("a")]) }), /strip/);
});

test("Foreman's terminal is found by its new name and by the old Master control name", () => {
  assert.ok(isForemanTerminal("Foreman"));
  assert.ok(isForemanTerminal("Master control"));
  assert.ok(isForemanTerminal("Master control (2)"));
  assert.equal(isForemanTerminal("a · claude"), false);
});

test("boardUrl gives the default Jira project's board, else null", () => {
  const jira = (over) => ({
    tracker: "jira",
    scope: { project: "SW" },
    board: { id: "1" },
    default: true,
    ...over,
  });
  assert.equal(
    boardUrl("https://x.atlassian.net/", [jira()]),
    "https://x.atlassian.net/jira/software/projects/SW/boards/1",
  );
  assert.equal(boardUrl("https://x.atlassian.net", [jira({ board: undefined })]), null);
  assert.equal(boardUrl(undefined, [jira()]), null);
  assert.equal(boardUrl("https://x.atlassian.net", [jira({ tracker: "github" })]), null);
  // Several projects and none marked default: no guess.
  assert.equal(
    boardUrl("https://x.atlassian.net", [jira({ default: false }), jira({ default: false })]),
    null,
  );
});

// SW-1003: the title-bar toggle hides merged cards waiting on a release, and says how many.
test("hide waiting on release: two merged and one working leave one card, the count reads 2", () => {
  const names = ["m1", "m2", "w"];
  const nodes = (life, statuses = {}) =>
    buildTree(
      names.map((n) => ws(n)),
      names.map((n) => st(n, statuses[n] ?? (n === "w" ? ag("working") : {}))),
      null,
      [],
      { lifecycles: new Map(Object.entries(life)) },
    );
  const merged = { m1: "merged", m2: "merged", w: "working" };
  const cards = (html) =>
    [...html.matchAll(/<article class="card[^"]*" id="ws-([^"]+)"/g)].map((m) => m[1]);

  const off = renderCards(nodes(merged));
  assert.deepEqual(cards(off), names, "off: every card, as today");
  assert.doesNotMatch(off, /hidden/);

  const on = renderCards(nodes(merged), { hideMerged: true });
  assert.deepEqual(cards(on), ["w"]);
  assert.match(on, /data-cmd="sandbox.showMerged"[^>]*>2 hidden · waiting on release</);

  // A release ships, or it needs the person: back on the next poll.
  assert.deepEqual(cards(renderCards(nodes({ ...merged, m1: "shipped" }), { hideMerged: true })), [
    "m1",
    "w",
  ]);
  const asks = nodes(merged, { m2: ag("needs-you", null, "Ship it?") });
  const shown = renderCards(asks, { hideMerged: true });
  assert.deepEqual(cards(shown), ["m2", "w"]);
  // SW-1133: a machine-wide notice (registry sync) is not waiting in this workspace.
  const notice = ag("needs-you");
  notice.workspaceState.needs = [
    {
      id: "notice:registry-werkmeister",
      kind: "notice",
      what: "Registry sync needed: the werkmeister fragment changed",
      since: null,
      action: "Run werkmeister registry sync",
      source: "notice",
    },
  ];
  assert.deepEqual(cards(renderCards(nodes(merged, { m2: notice }), { hideMerged: true })), ["w"]);
  // A held PR wake is a notice for this workspace's own session: still shown.
  const wake = ag("needs-you");
  wake.workspaceState.needs = [
    {
      id: "notice:wake-s1",
      kind: "notice",
      what: "A PR update is waiting for your open session",
      since: null,
      action: "Send that session a message, or let it finish its turn",
      source: "notice",
      session: "s1",
    },
  ];
  assert.deepEqual(cards(renderCards(nodes(merged, { m2: wake }), { hideMerged: true })), [
    "m2",
    "w",
  ]);
  // The strip still counts the hidden ones: a merged workspace whose other repo has a red PR.
  const extra = {
    lifecycles: new Map([["m1", "merged"]]),
    prs: new Map([["m1", [{ url: PR, state: "OPEN", ci: "fail", failingChecks: 1 }]]]),
  };
  const review = buildTree([ws("m1")], [st("m1")], null, [], extra);
  const hiddenReview = renderCards(review, {
    hideMerged: true,
    strip: stripOf(review, [st("m1")], extra),
  });
  assert.deepEqual(cards(hiddenReview), []);
  assert.match(
    hiddenReview,
    /<header class="strip"><div class="chips"><a href="#ws-m1" class="c-errorForeground">1 CI failed or conflicts<\/a><div>.*1 hidden · waiting on release/,
  );
});

// --- ACP relay (spike): the live line, pushed by the daemon instead of polled -----

const NOW = 10 * 60_000;
const live = (kind, text, agoMs = 0) => ({
  workspace: "a",
  sessionId: "s",
  kind,
  text,
  at: NOW - agoMs,
});

test("a card shows the relay's live line under the activity line", () => {
  const nodes = buildTree([ws("a")], [st("a")], null, []);
  const html = renderCards(nodes, {
    live: new Map([["a", live("tool", "Edit <src>/a.ts")]]),
    now: NOW,
  });
  assert.match(html, /<div class="live">● Edit &#60;src&#62;\/a\.ts<\/div>/);
  // No line for a workspace the relay has said nothing about.
  assert.doesNotMatch(renderCards(nodes, { live: new Map(), now: NOW }), /class="live/);
});

test("liveLine colours needs-you and lets old lines go", () => {
  assert.deepEqual(liveLine(live("needs-you", "Needs you: Run tests"), NOW), {
    text: "● Needs you: Run tests",
    needs: true,
  });
  assert.equal(liveLine(live("tool", "Edit a.ts", 16 * 60_000), NOW), null);
  // A finished turn is news for a minute or two, not for the next quarter hour.
  assert.notEqual(liveLine(live("turn-end", "Finished its turn", 60_000), NOW), null);
  assert.equal(liveLine(live("turn-end", "Finished its turn", 3 * 60_000), NOW), null);
});
