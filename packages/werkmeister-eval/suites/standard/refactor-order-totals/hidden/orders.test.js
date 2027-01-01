import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizeOrder } from "../src/orders.js";

test("an order's summary holds its total", () => {
  const lines = [
    { name: "Mug", cents: 1250, quantity: 2 },
    { name: "Tea", cents: 499, quantity: 1 },
  ];
  assert.deepEqual(summarizeOrder({ id: "A1", lines }), { id: "A1", items: 2, total: 2999 });
});
