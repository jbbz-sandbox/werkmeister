import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { FEATURES, route, SERVICES, STAGES } from "./home-sections.mjs";

const read = (f) => readFileSync(join(import.meta.dirname, f), "utf8");

test("Follow a ticket walks Research, Spec, Build, Review and Close, each with a gate", () => {
  assert.deepEqual(
    STAGES.map((s) => s.name),
    ["Research", "Spec", "Build", "Review", "Close"],
  );
  for (const s of STAGES) assert.match(s.gate, /^You /, s.name);
});

test("the stages name the feature workflow's real folders and files", () => {
  const icm = read("../../docs/icm-workflows.md");
  const lifecycle = read("../../docs/workspace-lifecycle.md");
  assert.deepEqual(STAGES.map((s) => s.folder).slice(0, 4), [
    "01_research",
    "02_spec",
    "03_implement",
    "04_propose",
  ]);
  for (const { folder, writes } of STAGES.slice(0, 3)) {
    assert.ok(icm.includes(folder.slice(3)), folder);
    assert.ok(icm.includes(writes), writes);
  }
  for (const name of ["postmortem.md", "In Progress", "In Review", "Done"])
    assert.ok(lifecycle.includes(name), name);
});

test("a request reaches the feature's container only for a service the feature runs", () => {
  const [checkout, search] = FEATURES;
  assert.equal(route(checkout, "checkout").target, "checkout-retry-checkout");
  assert.equal(route(checkout, "checkout").where, "slot 1");
  assert.equal(route(checkout, "search").local, false);
  assert.equal(route(checkout, "search").target, "search baseline");
  assert.equal(route(search, "search").where, "slot 2");
  for (const f of FEATURES) for (const s of f.services) assert.ok(SERVICES.includes(s), s);
});

test("the home page shows both sections in the guide's order, and neither moves on its own", () => {
  const theme = read(".vitepress/theme/index.mjs");
  const order = ["CraneHero", "FollowTicket", "FeatureRouting", "FieldManual"].map((c) =>
    theme.indexOf(`h(${c})`),
  );
  assert.ok(
    order.every((at, i) => at > (order[i - 1] ?? 0)),
    order.join(", "),
  );
  for (const f of ["FollowTicket.vue", "FeatureRouting.vue", "tabs.mjs"])
    assert.doesNotMatch(
      read(`.vitepress/theme/${f}`),
      /setInterval|setTimeout|requestAnimationFrame|autoplay|@keyframes/,
      f,
    );
});
