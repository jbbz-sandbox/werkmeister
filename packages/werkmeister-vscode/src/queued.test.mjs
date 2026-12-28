// SW-1507: the card says Queued with its place, still counts the PR as open, and goes back to Open.
import assert from "node:assert/strict";
import { test } from "node:test";
import { prNeeds } from "../../werkmeister-core/dist/workspace_state.js";
import { buildTree } from "../out/build-tree.js";
import { renderCards } from "../out/cards.js";
import { snapshot } from "../scripts/snapshot-fixture.mjs";

const fixture = snapshot("busy").statuses.find((s) => s.workspaceState?.needs.length === 0);
const { workspaceState } = fixture;
const status = {
  ...fixture,
  name: "one",
  workspaceState: { ...workspaceState, phase: { id: "pr-open", label: "PR open", stage: null } },
};
const entry = { name: "one", path: "/ws/one", issueId: null, issueUrl: null, labels: [] };

function card(over) {
  const pr = {
    repo: "app",
    branch: "b",
    url: "https://github.com/o/app/pull/1",
    state: "OPEN",
    title: "t",
    labels: [],
    ci: "pass",
    failingChecks: 0,
    ...over,
  };
  const { needs, phaseDetail } = prNeeds([pr]);
  const nodes = buildTree([entry], [status], null, [], {
    prs: new Map([["one", [pr]]]),
    prNeeds: new Map([["one", { prNeeds: needs, phaseDetail }]]),
  });
  const find = (list) => {
    for (const n of list ?? []) {
      const hit = n.kind === "pr" ? n : find(n.children);
      if (hit) return hit;
    }
  };
  return { pr: find(nodes).pr, html: renderCards(nodes) };
}

test("a queued PR says Queued, gives its place and still counts as open", () => {
  const { pr, html } = card({ queuePosition: 2 });
  assert.equal(pr.status[0].text, "Queued");
  assert.equal(pr.open, true);
  assert.match(html, /PR open · queued \(#2\)/);
  const open = card({});
  assert.equal(open.pr.status[0].text, "Open");
  assert.equal(open.pr.open, true);
  assert.doesNotMatch(open.html, /queued/i);
});
