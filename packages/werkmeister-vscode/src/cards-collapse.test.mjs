// SW-865: from seven workspaces on, a card that asks nothing is one line until it is clicked.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CARD_COMMANDS, renderCards } from "../out/cards.js";
import { reviewRepo } from "../scripts/snapshot-fixture.mjs";

const node = (name, card = {}) => ({
  kind: "workspace",
  id: name,
  label: name,
  description: "",
  tooltip: "",
  icon: { id: "sync", color: "charts.green" },
  contextValue: "workspace",
  workspace: { name, path: `/ws/${name}`, issueId: null, issueUrl: null, labels: [] },
  children: [],
  card: {
    state: "◌ Working",
    activity: null,
    phase: null,
    needs: [],
    crash: null,
    meta: "",
    pips: [],
    outputs: [],
    issueId: null,
    needsYou: false,
    action: null,
    waitingRelease: false,
    ...card,
  },
});
const many = (n) => Array.from({ length: n }, (_, i) => node(`w${i}`));
const slim = (html) => [...html.matchAll(/class="card slim" id="ws-([^"]+)"/g)].map((m) => m[1]);

test("six cards are whole, seven are one line each: arrow, name, state, right-click menu", () => {
  assert.deepEqual(slim(renderCards(many(6))), []);
  assert.doesNotMatch(renderCards(many(6)), /chevron/);
  const html = renderCards(many(7));
  assert.equal(slim(html).length, 7);
  assert.match(
    html,
    /<button type="button" class="card slim" id="ws-w0" data-cmd="toggle" data-id="w0" aria-expanded="false" data-vscode-context="[^"]+"><span class="chevron" aria-hidden="true"><\/span><span class="name">w0<\/span><span class="c-charts-green">◌ Working<\/span><\/button>/,
  );
});

test("a closed card keeps its progress bar, and its containers wait for the click", () => {
  const services = [
    { kind: "service", label: "api", icon: {}, description: "healthy", glyph: "●" },
  ];
  const busy = { ...node("busy", { pips: ["done", "current"] }), children: services };
  const line = (o) => renderCards([...many(6), busy], o).match(/id="ws-busy".*/)[0];
  assert.match(line(), /Working<\/span><div class="stages"[^>]*title="1 of 2 stages done"/);
  assert.doesNotMatch(line(), /healthy/);
  assert.match(line({ opened: new Set(["busy"]) }), /class="stages".*api.*healthy/);
});

test("a card that needs you and the one in the active terminal stay whole, with nothing to collapse", () => {
  const nodes = [...many(6), node("ask", { needsYou: true, state: "● Needs you" })];
  const html = renderCards(nodes, {
    inTerminal: { kind: "workspace", name: "w2" },
    // Opened by a click earlier: they are open for another reason now.
    opened: new Set(["ask", "w2"]),
  });
  assert.deepEqual(slim(html), ["w0", "w1", "w3", "w4", "w5"]);
  assert.doesNotMatch(html, /chevron up/);
});

test("a clicked card opens with an up arrow before its name; the click is the page's own, never a VS Code command", () => {
  const html = renderCards(many(7), { opened: new Set(["w3"]) });
  assert.deepEqual(slim(html), ["w0", "w1", "w2", "w4", "w5", "w6"]);
  assert.equal(html.match(/chevron up/g).length, 1);
  assert.match(
    html,
    /<div class="row"><button type="button" data-cmd="toggle" data-id="w3" class="toggle" aria-expanded="true" aria-label="Collapse w3" title="Collapse"><span class="chevron up" aria-hidden="true"><\/span><\/button><span class="name">w3</,
  );
  assert.ok(!CARD_COMMANDS.includes("toggle"));
});

test("cards hidden by the toggle and rows that are no workspace don't count", () => {
  const legend = { ...node("legend"), kind: "legend", card: undefined };
  const nodes = [legend, ...many(6), node("m", { waitingRelease: true })];
  assert.deepEqual(slim(renderCards(nodes, { hideMerged: true })), []);
  assert.equal(slim(renderCards(nodes)).length, 7);
});

test("SW-1749: an open review keeps its card whole and in sight; a closed one waits for the card to open", () => {
  const review = (open) => ({
    hideMerged: true,
    reviews: new Map([
      [
        "/ws/m",
        {
          repos: [reviewRepo("api", [["aaaaaaaaaa", "SW-1 one", [["M", "a.py"]]]])],
          ticks: new Set(),
          open,
          openCommits: new Set(["api/aaaaaaaaaa"]),
        },
      ],
    ]),
  });
  const nodes = [...many(7), node("m", { waitingRelease: true })];
  assert.doesNotMatch(renderCards(nodes, review(false)), /ws-m/);
  assert.doesNotMatch(
    renderCards(nodes, { ...review(false), hideMerged: false }),
    /Review commits/,
  );
  const html = renderCards(nodes, review(true));
  assert.equal(slim(html).length, 7);
  assert.match(html, /aria-label="Collapse m".*SW-1 one.*a\.py/s);
  assert.equal(renderCards(nodes, review(true)), html);
});

test("a name is escaped in the line too", () => {
  const html = renderCards([...many(6), node('<img src="x">')]);
  assert.doesNotMatch(html, /<img/);
});
