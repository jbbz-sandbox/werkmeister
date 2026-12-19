import assert from "node:assert/strict";
import { test } from "node:test";
import { pickInitial, readChoice, remember, STORAGE_KEY, SURFACES } from "./surface-choice.mjs";

test("the remembered surface opens when the page has a tab for it", () => {
  assert.equal(pickInitial(["cli", "dashboard"], "dashboard"), "dashboard");
});

test("a remembered surface the page has no tab for opens the first tab", () => {
  assert.equal(pickInitial(["cli", "dashboard"], "sdk"), "cli");
  assert.equal(pickInitial(["cli"], null), "cli");
});

test("blocked storage reads as no pick and a write to it doesn't throw", () => {
  const blocked = {
    getItem() {
      throw new Error("denied");
    },
    setItem() {
      throw new Error("denied");
    },
  };
  assert.equal(readChoice(blocked), null);
  assert.doesNotThrow(() => remember(blocked, "cli"));
});

test("a pick is stored under the one key", () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  remember(storage, "dashboard");
  assert.equal(store.get(STORAGE_KEY), "dashboard");
  assert.equal(readChoice(storage), "dashboard");
});

test("every surface id is unique", () => {
  const ids = SURFACES.map(([id]) => id);
  assert.equal(new Set(ids).size, ids.length);
});
