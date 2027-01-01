import assert from "node:assert/strict";
import { test } from "node:test";
import { renderInvoice } from "../src/invoice.js";
import { summarizeOrder } from "../src/orders.js";
import { orderTotal } from "../src/pricing.js";

const lines = [
  { name: "Mug", cents: 1250, quantity: 2 },
  { name: "Tea", cents: 499, quantity: 1 },
];

// 2999 less 15 % (450) is 2549; with 8 % tax (204) that is 2753.
for (const [name, order, total, shown] of [
  ["no discount or tax", { lines }, 2999, "$29.99"],
  ["a discount", { lines, discount: 15 }, 2549, "$25.49"],
  ["tax", { lines, tax: 8 }, 3239, "$32.39"],
  ["a discount, then tax", { lines, discount: 15, tax: 8 }, 2753, "$27.53"],
  ["an empty order", { lines: [], discount: 15, tax: 8 }, 0, "$0.00"],
])
  test(`${name}: the total, the summary and the invoice agree`, () => {
    const full = { id: "A1", ...order };
    assert.equal(orderTotal(full), total);
    assert.deepEqual(summarizeOrder(full), { id: "A1", items: order.lines.length, total });
    assert.equal(renderInvoice(full).split("\n").at(-1), `Total: ${shown}`);
  });
